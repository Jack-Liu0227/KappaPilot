use super::types::*;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};

pub struct Store {
    pub connection: Connection,
    _writer_lock: File,
}

pub fn timestamp() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn id(prefix: &str) -> Result<String, String> {
    let mut random = [0_u8; 16];
    getrandom::fill(&mut random).map_err(|e| e.to_string())?;
    Ok(format!(
        "{prefix}-{}",
        random
            .iter()
            .map(|v| format!("{v:02x}"))
            .collect::<String>()
    ))
}

pub fn canonical_workspace(workspace: &Path) -> Result<PathBuf, String> {
    let root = workspace.canonicalize().map_err(|e| e.to_string())?;
    if !root.is_dir() {
        return Err("Workflow workspace is not a directory".into());
    }
    Ok(root)
}

pub fn reject_state_link(path: &Path) -> Result<(), String> {
    crate::agent_config::reject_link(path)
        .map_err(|_| "Workflow state cannot follow symbolic links or reparse points".into())
}

pub fn state_directory(root: &Path) -> Result<PathBuf, String> {
    let dir = root.join(".kappapilot");
    reject_state_link(&dir)?;
    match std::fs::create_dir(&dir) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error.to_string()),
    }
    reject_state_link(&dir)?;
    if !dir.is_dir()
        || !dir
            .canonicalize()
            .map_err(|e| e.to_string())?
            .starts_with(root)
    {
        return Err("Workflow state directory escapes the workspace".into());
    }
    Ok(dir)
}

fn state_options() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.read(true).write(true);
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(0x20000); // O_NOFOLLOW
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(0x100); // O_NOFOLLOW
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    options
}

fn verify_open_file(file: File) -> Result<File, String> {
    let metadata = file.metadata().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err("Workflow state file cannot be a reparse point".into());
        }
    }
    if !metadata.is_file() {
        return Err("Workflow state target must be a regular file".into());
    }
    Ok(file)
}

pub fn create_state_file(path: &Path) -> Result<File, String> {
    reject_state_link(path)?;
    verify_open_file(
        state_options()
            .create_new(true)
            .open(path)
            .map_err(|e| e.to_string())?,
    )
}

pub fn open_database(path: &Path) -> Result<Connection, String> {
    open_database_with_flags(path, OpenFlags::default())
}

fn open_database_with_flags(path: &Path, flags: OpenFlags) -> Result<Connection, String> {
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut sidecar = path.as_os_str().to_os_string();
        sidecar.push(suffix);
        reject_state_link(Path::new(&sidecar))?;
    }
    Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_NOFOLLOW)
        .map_err(|e| e.to_string())
}

pub(crate) fn read_task_snapshot(root: &Path) -> Result<WorkflowTaskSnapshot, String> {
    let state = root.join(".kappapilot");
    reject_state_link(&state)?;
    let database = state.join("workflows.db");
    reject_state_link(&database)?;
    if !database.try_exists().map_err(|error| error.to_string())? {
        return Ok(WorkflowTaskSnapshot::default());
    }
    let mut connection = open_database_with_flags(&database, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let snapshot = connection.transaction().map_err(|error| error.to_string())?;
    let runs = read_all::<Snapshot>(&snapshot, "SELECT json FROM workflow_runs ORDER BY rowid DESC")?;
    let drafts = read_all::<Draft>(
        &snapshot,
        "SELECT draft.json FROM workflow_drafts draft
         WHERE json_type(draft.json, '$.preparedRun') = 'object'
           AND json_extract(draft.json, '$.discardedAt') IS NULL
           AND NOT EXISTS (SELECT 1 FROM workflow_runs run WHERE run.request_id = draft.id)
         ORDER BY draft.rowid DESC",
    )?;
    Ok(WorkflowTaskSnapshot {
        runs: runs.into_iter().map(WorkflowRunSummary::from).collect(),
        drafts: drafts.into_iter().filter_map(|draft| {
            let prepared = draft.prepared_run?;
            Some(WorkflowDraftSummary {
                draft_id: draft.id,
                owner_session_id: prepared.owner_session_id,
                origin_message_id: prepared.origin_message_id,
                title: draft.definition.title,
                updated_at: draft.updated_at,
            })
        }).collect(),
    })
}

fn read_all<T: serde::de::DeserializeOwned>(connection: &Connection, query: &str) -> Result<Vec<T>, String> {
    let mut statement = connection.prepare(query).map_err(|error| error.to_string())?;
    let rows = statement.query_map([], |row| row.get::<_, String>(0)).map_err(|error| error.to_string())?;
    rows.map(|row| {
        serde_json::from_str(&row.map_err(|error| error.to_string())?).map_err(|error| error.to_string())
    }).collect()
}

impl Store {
    pub fn open(root: &Path) -> Result<Self, String> {
        let dir = state_directory(root)?;
        let lock_path = dir.join("workflows.lock");
        reject_state_link(&lock_path)?;
        let writer_lock = verify_open_file(
            state_options()
                .create(true)
                .truncate(false)
                .open(lock_path)
                .map_err(|e| e.to_string())?,
        )?;
        writer_lock
            .try_lock()
            .map_err(|e| format!("Another workflow host owns this workspace: {e}"))?;
        let connection = open_database(&dir.join("workflows.db"))?;
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        connection
            .pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| e.to_string())?;
        connection
            .pragma_update(None, "synchronous", "FULL")
            .map_err(|e| e.to_string())?;
        connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS workflow_meta(key TEXT PRIMARY KEY,value INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS workflow_drafts(id TEXT PRIMARY KEY,json TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS workflow_revisions(id TEXT PRIMARY KEY,json TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS workflow_runs(id TEXT PRIMARY KEY,request_id TEXT UNIQUE NOT NULL,json TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS workflow_events(run_id TEXT NOT NULL,sequence INTEGER NOT NULL,json TEXT NOT NULL,PRIMARY KEY(run_id,sequence));"
        ).map_err(|e| e.to_string())?;
        let version: Option<u32> = connection
            .query_row(
                "SELECT value FROM workflow_meta WHERE key='schema_version'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        match version {
            None => {
                connection
                    .execute(
                        "INSERT INTO workflow_meta(key,value) VALUES('schema_version',?1)",
                        [SCHEMA_VERSION],
                    )
                    .map_err(|e| e.to_string())?;
            }
            Some(SCHEMA_VERSION) => {}
            Some(_) => {
                return Err(
                    "Unsupported durable workflow store version; do not downgrade or discard it"
                        .into(),
                )
            }
        }
        connection.execute(
            "CREATE INDEX IF NOT EXISTS workflow_event_kind
             ON workflow_events(run_id, json_extract(json, '$.kind'), sequence)", [],
        ).map_err(|e| e.to_string())?;
        Ok(Self {
            connection,
            _writer_lock: writer_lock,
        })
    }

    pub fn draft(&self, id: &str) -> Result<Draft, String> {
        self.read("workflow_drafts", id)
    }
    pub fn find_draft(&self, id: &str) -> Result<Option<Draft>, String> {
        self.find("workflow_drafts", id)
    }
    pub fn insert_draft(&self, draft: &Draft) -> Result<(), String> {
        self.connection.execute(
            "INSERT INTO workflow_drafts(id,json) VALUES(?1,?2)",
            params![draft.id, serde_json::to_string(draft).map_err(|error| error.to_string())?],
        ).map_err(|error| error.to_string())?;
        Ok(())
    }
    pub fn revision(&self, id: &str) -> Result<Revision, String> {
        self.read("workflow_revisions", id)
    }
    pub(super) fn revision_canvas(&self, id: &str) -> Result<Option<WorkflowCanvas>, String> {
        Ok(self.find::<Revision>("workflow_revisions", id)?
            .and_then(|revision| revision.definition.canvas))
    }
    pub fn run(&self, id: &str) -> Result<Snapshot, String> {
        self.read("workflow_runs", id)
    }

    fn read<T: serde::de::DeserializeOwned>(&self, table: &str, id: &str) -> Result<T, String> {
        self.find(table, id)?.ok_or_else(|| "Workflow record was not found".to_string())
    }

    fn find<T: serde::de::DeserializeOwned>(&self, table: &str, id: &str) -> Result<Option<T>, String> {
        let json: Option<String> = self
            .connection
            .query_row(
                &format!("SELECT json FROM {table} WHERE id=?1"),
                [id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        json.map(|json| serde_json::from_str(&json)
            .map_err(|error| format!("Invalid durable workflow record: {error}")))
            .transpose()
    }

    pub fn runs(&self) -> Result<Vec<Snapshot>, String> {
        self.all("workflow_runs")
    }
    pub fn drafts(&self) -> Result<Vec<Draft>, String> {
        read_all(&self.connection,
            "SELECT draft.json FROM workflow_drafts draft
             WHERE json_extract(draft.json, '$.preparedRun') IS NULL
                OR NOT EXISTS (SELECT 1 FROM workflow_runs run WHERE run.request_id = draft.id)
             ORDER BY draft.rowid DESC")
    }

    fn all<T: serde::de::DeserializeOwned>(&self, table: &str) -> Result<Vec<T>, String> {
        read_all(&self.connection, &format!("SELECT json FROM {table} ORDER BY rowid DESC"))
    }

    pub fn existing_start(&self, request_id: &str) -> Result<Option<Snapshot>, String> {
        let row: Option<String> = self
            .connection
            .query_row(
                "SELECT json FROM workflow_runs WHERE request_id=?1",
                [request_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        row.map(|json| serde_json::from_str(&json).map_err(|e| e.to_string()))
            .transpose()
    }

    pub fn save_run(
        &mut self,
        run: &mut Snapshot,
        kind: &str,
        node_id: Option<&str>,
        attempt_id: Option<&str>,
        message: &str,
    ) -> Result<(), String> {
        run.sequence += 1;
        run.updated_at = timestamp();
        let event = Event {
            schema_version: 1,
            run_id: run.run_id.clone(),
            sequence: run.sequence,
            timestamp: run.updated_at,
            kind: kind.into(),
            node_id: node_id.map(str::to_owned),
            attempt_id: attempt_id.map(str::to_owned),
            message: message.into(),
        };
        let transaction = self.connection.transaction().map_err(|e| e.to_string())?;
        transaction
            .execute(
                "UPDATE workflow_runs SET json=?1 WHERE id=?2",
                params![
                    serde_json::to_string(run).map_err(|e| e.to_string())?,
                    run.run_id
                ],
            )
            .map_err(|e| e.to_string())?;
        transaction
            .execute(
                "INSERT INTO workflow_events(run_id,sequence,json) VALUES(?1,?2,?3)",
                params![
                    run.run_id,
                    event.sequence,
                    serde_json::to_string(&event).map_err(|e| e.to_string())?
                ],
            )
            .map_err(|e| e.to_string())?;
        transaction.commit().map_err(|e| e.to_string())
    }

    pub fn record_node_event(
        &mut self,
        run_id: &str,
        kind: &str,
        node_id: &str,
        attempt_id: &str,
        generation: u64,
        message: &str,
    ) -> Result<(), String> {
        let mut run = self.run(run_id)?;
        if run.control != RunControl::Running {
            return Ok(());
        }
        let Some(attempt) = run.nodes.iter_mut()
            .find(|node| node.node.id() == node_id && node.status.active())
            .and_then(|node| node.attempts.last_mut())
            .filter(|a| a.id == attempt_id && a.generation == generation) else { return Ok(()) };
        attempt.updated_at = timestamp();
        self.save_run(&mut run, kind, Some(node_id), Some(attempt_id), message)
    }

    pub fn insert_run(&mut self, run: &mut Snapshot, request_id: &str) -> Result<(), String> {
        run.sequence = 1;
        run.updated_at = timestamp();
        let event = Event {
            schema_version: 1,
            run_id: run.run_id.clone(),
            sequence: 1,
            timestamp: run.updated_at,
            kind: "run.started".into(),
            node_id: None,
            attempt_id: None,
            message: "Workflow bindings and execution ownership were saved before dispatch".into(),
        };
        let transaction = self.connection.transaction().map_err(|e| e.to_string())?;
        transaction
            .execute(
                "INSERT INTO workflow_runs(id,request_id,json) VALUES(?1,?2,?3)",
                params![
                    run.run_id,
                    request_id,
                    serde_json::to_string(run).map_err(|e| e.to_string())?
                ],
            )
            .map_err(|e| e.to_string())?;
        transaction
            .execute(
                "INSERT INTO workflow_events(run_id,sequence,json) VALUES(?1,?2,?3)",
                params![
                    run.run_id,
                    1,
                    serde_json::to_string(&event).map_err(|e| e.to_string())?
                ],
            )
            .map_err(|e| e.to_string())?;
        transaction.commit().map_err(|e| e.to_string())
    }

    pub fn events(&self, run_id: &str, after: u64) -> Result<Vec<Event>, String> {
        let mut statement = self.connection.prepare("SELECT json FROM workflow_events WHERE run_id=?1 AND sequence>?2 ORDER BY sequence LIMIT 1000").map_err(|e| e.to_string())?;
        let rows = statement
            .query_map(params![run_id, after], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.map(|row| {
            serde_json::from_str(&row.map_err(|e| e.to_string())?).map_err(|e| e.to_string())
        })
        .collect()
    }

    // Notification receipts can follow thousands of progress events. Read the
    // full durable history independently of the UI's paginated event feed.
    pub fn completion_notified(&self, run_id: &str) -> Result<bool, String> {
        self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM workflow_events WHERE run_id=?1
             AND json_extract(json, '$.kind')='run.completion_notified')",
            [run_id], |row| row.get(0),
        ).map_err(|e| e.to_string())
    }

    pub fn recovery_notice_due(&self, run_id: &str, limit: u32) -> Result<bool, String> {
        let (sent, last_notice, last_failure): (u32, Option<u64>, Option<u64>) = self.connection.query_row(
            "WITH history AS (SELECT sequence, json_extract(json, '$.kind') AS kind
                              FROM workflow_events WHERE run_id=?1)
             SELECT count(*) FILTER (WHERE kind='run.auto_recovery_dispatched'),
                    max(sequence) FILTER (WHERE kind='run.auto_recovery_dispatched'),
                    max(sequence) FILTER (WHERE kind GLOB '*failed' OR kind GLOB '*interrupted*'
                                          OR kind IN ('run.scheduler_unavailable','run.recovery_required'))
             FROM history", [run_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).map_err(|e| e.to_string())?;
        Ok(sent < limit && (last_notice.is_none() || last_failure > last_notice))
    }

    pub fn set_run_archived(&mut self, run_id: &str, archived: bool, verification: Option<&str>) -> Result<Snapshot, String> {
        let mut run = self.run(run_id)?;
        let target = if archived { Some(run.archived_at.unwrap_or_else(timestamp)) } else { None };
        if run.archived_at == target {
            return Ok(run);
        }
        run.archived_at = target;
        let (kind, msg) = if archived {
            ("run.archived", verification.unwrap_or("Workflow run archived"))
        } else {
            ("run.unarchived", "Workflow run restored from archive")
        };
        self.save_run(&mut run, kind, None, None, msg)?;
        Ok(run)
    }

    pub fn delete_run(&mut self, run_id: &str) -> Result<bool, String> {
        let tx = self.connection.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM workflow_drafts WHERE id=(SELECT request_id FROM workflow_runs WHERE id=?1)
                    AND json_extract(json, '$.preparedRun') IS NOT NULL", [run_id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM workflow_events WHERE run_id=?1", [run_id])
            .map_err(|e| e.to_string())?;
        let deleted = tx
            .execute("DELETE FROM workflow_runs WHERE id=?1", [run_id])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(deleted > 0)
    }

    pub fn purge_session_tasks(&mut self, session_id: &str) -> Result<Vec<String>, String> {
        let run_ids: Vec<String> = self
            .runs()?
            .into_iter()
            .filter(|run| run.owner_session_id.as_deref() == Some(session_id))
            .map(|run| run.run_id)
            .collect();
        let tx = self.connection.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM workflow_drafts WHERE json_extract(json, '$.preparedRun.ownerSessionId') = ?1", [session_id])
            .map_err(|e| e.to_string())?;
        for run_id in &run_ids {
            tx.execute("DELETE FROM workflow_events WHERE run_id=?1", [run_id])
                .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM workflow_runs WHERE id=?1", [run_id])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(run_ids)
    }
}
