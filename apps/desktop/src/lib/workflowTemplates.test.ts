import { describe, expect, it } from "vitest";
import { parseWorkflowDefinition, type WorkflowExpert, type WorkflowNode, type WorkflowDefinition } from "@ai4s/sdk";
import { insertWorkflowModule, instantiateWorkflowTemplate, missingWorkflowExperts, requiredConnectors, WORKFLOW_TEMPLATES } from "./workflowTemplates";
import { scopeBuiltinOutputs } from "./workflowOutputPaths";
import { layoutDag } from "@/components/workflow/dagLayout";
import atomisticTemplate from "../../../../runtime/extensions/capabilities/materials-atomistic/workflows/structure-relax-phonon.json";

describe("versioned built-in workflow definitions", () => {
  it("provides a versioned workflow for each starter task", () => {
    expect(WORKFLOW_TEMPLATES.map((template) => template.id)).toEqual([
      "inverse-design",
      "literature-review",
      "literature-data",
      "crystal-design",
      "ai4kappa-screen",
      "phonon-spectrum",
      "phono3py-bte",
      "synthesis-plan",
      "experimental-feedback",
    ]);
    const expectedVersions: Record<string, number> = {
      "inverse-design": 10,
      "literature-review": 6,
      "literature-data": 3,
      "crystal-design": 3,
      "ai4kappa-screen": 4,
      "phonon-spectrum": 2,
      "phono3py-bte": 3,
      "synthesis-plan": 4,
      "experimental-feedback": 2,
    };
    for (const template of WORKFLOW_TEMPLATES) {
      expect(template.version).toBe(expectedVersions[template.id]);
      expect(template.definition.schemaVersion).toBe(2);
      expect(parseWorkflowDefinition(template.definition)).toEqual(template.definition);
      expect(layoutDag(template.definition.nodes).invalid).toBe(false);
      for (const node of template.definition.nodes) {
        if (node.kind === "agent") expect(node.model).toEqual({ kind: "inherit-expert" });
      }
      const scope = template.id === "experimental-feedback" ? "measurementsPath" : "materialSystem";
      expect(template.definition.inputsSchema?.some((f) => f.key === scope)).toBe(true);
    }
  });

  it("initializes inverse-design with auto literature intake and four study stages plus brief", () => {
    const template = WORKFLOW_TEMPLATES.find((item) => item.id === "inverse-design");
    if (!template) throw new Error("inverse-design template is missing");
    const definition = parseWorkflowDefinition(template.definition);
    expect(definition.nodes.map((node) => node.id)).toEqual([
      "auto_literature_seeds",
      "design_candidates",
      "simulate_screen",
      "plan_synthesis",
      "deliver_report",
      "present_study_brief",
    ]);
    expect(definition.inputsSchema?.filter((field) => field.required).map((field) => field.key)).toEqual([
      "materialSystem",
      "target",
    ]);
    expect(definition.inputsSchema?.find((field) => field.key === "candidateBudget")?.defaultValue).toBe(2);
    expect(definition.inputsSchema?.find((field) => field.key === "runMatterSimBTE")?.defaultValue).toBe(false);
    expect(definition.inputsSchema?.find((field) => field.key === "maxRecoveryRounds")?.defaultValue).toBe(1);
    expect(definition.nodes[0]).toMatchObject({ kind: "code", id: "auto_literature_seeds", dependsOn: [] });
    expect(definition.nodes[1]).toMatchObject({ kind: "code", id: "design_candidates", dependsOn: ["auto_literature_seeds"] });
    expect(definition.nodes[1]).toMatchObject({ script: expect.stringContaining("ag-chalcogenide-thermal/precomputed/screening_300k_demo.json") });
    expect(definition.nodes[1]).toMatchObject({ script: expect.stringContaining("# kappapilot-dependencies: documents") });
    expect(definition.nodes[2]).toMatchObject({ kind: "code", id: "simulate_screen", dependsOn: ["design_candidates"] });
    expect(definition.nodes[3]).toMatchObject({ kind: "code", id: "plan_synthesis", script: expect.stringContaining("run-study") });
    expect(definition.nodes[4]).toMatchObject({ kind: "code", id: "deliver_report", outputContract: { artifacts: ["results/thermal-conductivity/report.md", "results/thermal-conductivity/study.json"] } });
    expect(definition.nodes[5]).toMatchObject({ kind: "agent", id: "present_study_brief", expertId: "data-analyst" });
    expect(missingWorkflowExperts(definition, [])).toEqual(["data-analyst"]);
  });

  it("prepares batch review with query planning, coverage audit, source-linked synthesis and keeps it independent of Materials Project", () => {
    const review = WORKFLOW_TEMPLATES.find((item) => item.id === "literature-review")!.definition;
    expect(review.nodes.map((node) => node.id)).toEqual(["plan_queries", "read_papers", "coverage_audit", "synthesize_evidence", "assess_draft", "revise_manuscript", "assess_revision", "revision_decision", "repair_manuscript", "select_manuscript", "publish_review"]);
    expect(missingWorkflowExperts(review, [])).toEqual(["literature-researcher"]);
    expect(requiredConnectors(review)).toEqual([]);
    for (const node of review.nodes.filter((item) => item.kind === "code")) {
      expect(node.script).toContain("# kappapilot-python: workflow");
    }
    expect(review.nodes[4]).toMatchObject({ kind: "code", script: expect.stringContaining("assess-depth") });
    expect(review.nodes[5]).toMatchObject({ kind: "agent", dependsOn: ["assess_draft"] });
    expect(review.nodes[6]).toMatchObject({ kind: "code", dependsOn: ["revise_manuscript"] });
    expect(review.nodes[7]).toMatchObject({ kind: "if_else", branches: [{ id: "repair", condition: "nodes.assess_revision.outputs.ready == false" }] });
    expect(review.nodes[8]).toMatchObject({ kind: "agent", when: { sourceNode: "revision_decision", branchId: "repair" } });
    expect(review.nodes[10]).toMatchObject({ kind: "code", dependsOn: ["select_manuscript"], script: expect.stringContaining("--publication-review") });
    for (const node of [review.nodes[1], review.nodes[4], review.nodes[6], review.nodes[10]]) {
      expect(node).toMatchObject({ script: expect.stringContaining("prepare_documents()") });
    }
    expect(WORKFLOW_TEMPLATES[0].definition.nodes[1]).toMatchObject({
      args: expect.arrayContaining(["{{#inputs.literatureInput#}}"]),
    });
  });

  it("preserves previous-round inputs when starting a new feedback run", () => {
    const def = instantiateWorkflowTemplate(WORKFLOW_TEMPLATES.find((item) => item.id === "experimental-feedback")!);
    const old = "results/experimental-feedback/run-" + "a".repeat(32);
    def.defaultInputs = { previousRound: old + "/round.json", measurementsPath: old + "/filled.csv" };
    def.inputsSchema!.find((field) => field.key === "previousRound")!.defaultValue = old + "/round.json";
    const fresh = scopeBuiltinOutputs(def, "experimental-feedback", "b".repeat(32));
    expect(fresh.defaultInputs).toEqual(def.defaultInputs);
    expect(fresh.inputsSchema).toEqual(def.inputsSchema);
    expect(missingWorkflowExperts(fresh, [])).toEqual(["experiment-planner"]);
    expect(fresh.nodes[1]).toMatchObject({ kind: "code", script: expect.stringContaining("advance-round") });
    expect(JSON.stringify(fresh.nodes)).toContain("results/experimental-feedback/run-" + "b".repeat(32) + "/round.json");
    expect(JSON.stringify(fresh.nodes)).not.toContain("useDemoData");
  });

  it("isolates the atomistic template outputs on launch and on replay of a saved run", () => {
    const definition = parseWorkflowDefinition(atomisticTemplate);
    const first = "a".repeat(32);
    const second = "b".repeat(32);
    const launched = scopeBuiltinOutputs(definition, "structure-relax-phonon", first);
    const replayed = scopeBuiltinOutputs(launched, undefined, second);
    expect(replayed).toEqual(scopeBuiltinOutputs(definition, undefined, second));
    expect(JSON.stringify(replayed.nodes)).not.toContain(first);
    const root = "results/materials-relax-phonon/run-" + second;
    expect(replayed.nodes[1]).toMatchObject({ kind: "code", script: expect.stringContaining(root + "/relax") });
    expect(replayed.nodes[2]).toMatchObject({ kind: "code", inputs: [{ path: root + "/relax/engine/relaxed.cif" }],
      outputContract: { artifacts: expect.arrayContaining([root + "/phonon/engine/dispersion.csv"]) } });
  });

  it("isolates agent-proposed template and composed runs when rerun from a saved revision", () => {
    const template = WORKFLOW_TEMPLATES.find((item) => item.id === "inverse-design");
    if (!template) throw new Error("inverse-design template is missing");
    const next = "b".repeat(32);
    const root = "results/thermal-conductivity/run-" + next;
    for (const first of ["tpl-" + "a".repeat(32), "agent-" + "c".repeat(64)]) {
      const launched = scopeBuiltinOutputs(template.definition, "inverse-design", first);
      const serializedLaunch = JSON.stringify(launched.nodes);
      expect(serializedLaunch).toContain("/run-" + first + "/");
      const replayed = scopeBuiltinOutputs(launched, undefined, next);
      const serializedReplay = JSON.stringify(replayed.nodes);
      expect(serializedReplay).toContain(root + "/");
      expect(serializedReplay).not.toContain(first);
      expect(replayed.nodes.some((node) =>
        "outputContract" in node && (node.outputContract?.artifacts ?? []).some((path) => path.startsWith(root + "/")),
      )).toBe(true);
    }
  });

  it("keeps native file tools usable offline and requires only named external servers", () => {
    const definition = instantiateWorkflowTemplate(WORKFLOW_TEMPLATES[0]);
    definition.nodes = [
      { id: "local", kind: "tool", serverId: "scimesh", toolName: "read_text_file", dependsOn: [] },
    ];
    expect(requiredConnectors(definition)).toEqual([]);
    definition.nodes.push(
      { id: "query", kind: "tool", serverId: "archive", toolName: "search", dependsOn: [] },
      { id: "fetch", kind: "tool", serverId: "archive", toolName: "read", dependsOn: ["query"] },
    );
    expect(requiredConnectors(definition)).toEqual(["archive"]);
  });

  it("marks only literature-data and crystal-design as requiring materials-project MCP", () => {
    const mpIds = WORKFLOW_TEMPLATES.filter((t) => requiredConnectors(t.definition).includes("materials-project")).map((t) => t.id);
    expect(mpIds).toEqual(["literature-data", "crystal-design"]);

    const crystal = WORKFLOW_TEMPLATES.find((t) => t.id === "crystal-design")?.definition;
    const loopNode = crystal?.nodes.find((n) => n.kind === "loop");
    expect(loopNode).toMatchObject({
      kind: "loop",
      id: "mp_subsystems_loop",
      mode: "for_each",
      itemsExpr: "nodes.crystal_generate.outputs.subsystems",
    });
    const hullNode = crystal?.nodes.find((n) => n.id === "hull_stability");
    expect(hullNode?.kind).toBe("code");
    if (hullNode?.kind === "code") {
      expect(hullNode.script).toContain("--mp-phases");
    }

  });

  it("launches phonon-only and BTE computation with preflight and reporting stages", () => {
    const phonons = WORKFLOW_TEMPLATES.find((t) => t.id === "phonon-spectrum")?.definition;
    const bte = WORKFLOW_TEMPLATES.find((t) => t.id === "phono3py-bte")?.definition;
    expect(phonons?.nodes.some((n) => n.kind === "code" && n.script?.includes("'--mode', 'phonons'"))).toBe(true);
    expect(bte?.nodes.some((n) => n.kind === "code" && n.script?.includes("'--mode', 'bte'"))).toBe(true);
    expect(bte?.nodes.some((n) => n.kind === "if_else" && n.id === "stability_gate")).toBe(true);
    expect(bte?.inputsSchema?.map(({ key }) => key)).toEqual(expect.arrayContaining(["structurePath", "relaxationPath", "phononPath", "phono3pyYaml", "fc2Path", "fc3Path"]));
  });

  it("keeps agent outputs distinct and clones without mutating the source", () => {
    for (const template of WORKFLOW_TEMPLATES) {
      const outputs = template.definition.nodes.flatMap((node) =>
        node.kind === "agent" ? node.outputContract.artifacts : [],
      );
      expect(new Set(outputs).size).toBe(outputs.length);
      const copy = instantiateWorkflowTemplate(template);
      copy.title = "Project copy";
      copy.nodes[0].dependsOn.push("changed");
      expect(template.definition.title).not.toBe("Project copy");
      expect(template.definition.nodes[0].dependsOn).not.toContain("changed");
    }
  });

  it("requires exact loaded native expert identities instead of substituting a generic role", () => {
    const template = WORKFLOW_TEMPLATES.find((item) => item.id === "synthesis-plan")!;
    const experts: WorkflowExpert[] = [{ id: "research", description: "Generic researcher", model: null, mode: "subagent" }];
    expect(missingWorkflowExperts(template.definition, experts)).toEqual(["experiment-planner"]);
    expect(
      missingWorkflowExperts(template.definition, [
        ...experts,
        { id: "experiment-planner", description: "Experiment planner", model: null, mode: "subagent" },
      ]),
    ).toEqual([]);
  });

  it("inserts the same module twice with distinct identities, dependencies, artifacts, and directory references", () => {
    const source = WORKFLOW_TEMPLATES.find((item) => item.id === "synthesis-plan")!.definition;
    const n = source.nodes.length;
    const empty = { ...source, nodes: [], inputsSchema: [], limits: { ...source.limits, maxNodes: 24 } };
    const first = insertWorkflowModule(empty, source);
    const second = insertWorkflowModule(first, source, first.nodes[n - 1].id);
    expect(second.nodes).toHaveLength(n * 2);
    expect(new Set(second.nodes.map((node) => node.id)).size).toBe(n * 2);
    expect(second.nodes[n].dependsOn).toEqual([first.nodes[n - 1].id]);
    const outputs = second.nodes.flatMap((node) => (node.kind === "agent" ? node.outputContract.artifacts : []));
    expect(new Set(outputs).size).toBe(4);
    expect(layoutDag(second.nodes).invalid).toBe(false);
    expect(source.nodes[0].id).toBe("resolve_targets");
  });

  it("rejects a module before mutation when it exceeds the node budget or has an unavailable predecessor", () => {
    const source = WORKFLOW_TEMPLATES[0].definition;
    const target = { ...source, limits: { ...source.limits, maxNodes: source.nodes.length + 1 } };
    expect(() => insertWorkflowModule(target, source)).toThrow("node limit");
    expect(() => insertWorkflowModule({ ...source, nodes: [] }, source, "missing")).toThrow("predecessor");
    expect(target.nodes).toHaveLength(source.nodes.length);
  });

  it("keeps imported long custom node names within the host identity limit without collisions", () => {
    const template = instantiateWorkflowTemplate(WORKFLOW_TEMPLATES[0]);
    for (const stem of ["x".repeat(127), String.fromCodePoint(0x7814).repeat(40)]) {
      const source = {
        ...template,
        title: "A".repeat(500),
        nodes: template.nodes.slice(0, 2).map((node, index) => ({ ...node, id: `${stem}${index}`, dependsOn: [] })),
      };
      const result = insertWorkflowModule({ ...template, nodes: [], inputsSchema: [] }, source);
      expect(result.nodes.every((node) => new TextEncoder().encode(node.id).length <= 128)).toBe(true);
      expect(new Set(result.nodes.map((node) => node.id)).size).toBe(2);
      expect(layoutDag(result.nodes).invalid).toBe(false);
    }
  });

  it("rewrites mixed-node references, loop bodies and artifact paths when inserting a module", () => {
    const template = instantiateWorkflowTemplate(WORKFLOW_TEMPLATES[0]);
    const nodes: WorkflowNode[] = [
      { kind: "code", id: "calculate", dependsOn: [], language: "python", script: "write('workflows/kappa/results.csv')", outputContract: { artifacts: ["workflows/kappa/results.csv"], requireEvidence: true } },
      {
        kind: "loop",
        id: "batch",
        dependsOn: ["calculate"],
        mode: "for_each",
        itemsExpr: "nodes.calculate.outputs.items",
        maxIterations: 2,
        bodyNodes: [
          { kind: "template", id: "read", dependsOn: [], template: "jinja", source: "{{#nodes.calculate.outputs.val#}}" },
          { kind: "llm", id: "review", dependsOn: ["read"], model: { kind: "inherit-expert" }, userPrompt: "{{#nodes.read.outputs.val#}} workflows/kappa/results.csv" },
        ],
      },
      { kind: "human_gate", id: "approve", dependsOn: ["batch"], prompt: "Review workflows/kappa/results.csv", reviewArtifacts: ["workflows/kappa/results.csv"] },
    ];
    const source = { ...template, schemaVersion: 2, title: "Thermal", inputsSchema: [], nodes } satisfies WorkflowDefinition;
    const result = insertWorkflowModule({ ...template, schemaVersion: 2, inputsSchema: [], nodes: [] }, source);
    expect(result.nodes[0]).toMatchObject({
      id: "module-thermal-1.calculate",
      outputContract: { artifacts: ["workflows/modules/module-thermal-1/workflows/kappa/results.csv"] },
      script: "write('workflows/modules/module-thermal-1/workflows/kappa/results.csv')",
    });
    expect(result.nodes[1]).toMatchObject({
      itemsExpr: "nodes.module-thermal-1.calculate.outputs.items",
      bodyNodes: [
        { id: "read", dependsOn: [], source: "{{#nodes.module-thermal-1.calculate.outputs.val#}}" },
        { id: "review", dependsOn: ["read"], userPrompt: "{{#nodes.read.outputs.val#}} workflows/modules/module-thermal-1/workflows/kappa/results.csv" },
      ],
    });
    expect(result.nodes[2]).toMatchObject({ reviewArtifacts: ["workflows/modules/module-thermal-1/workflows/kappa/results.csv"] });
    expect(source.nodes[0].id).toBe("calculate");
  });

  it("includes nested experts and loop body nodes in prerequisite and budget checks", () => {
    const source = instantiateWorkflowTemplate(WORKFLOW_TEMPLATES.find((item) => item.id === "synthesis-plan")!);
    const agentNode = source.nodes.find((n) => n.kind === "agent")!;
    const loop: WorkflowNode = {
      kind: "loop",
      id: "loop",
      dependsOn: [],
      mode: "for_each",
      itemsExpr: "inputs.items",
      maxIterations: 2,
      bodyNodes: [{ ...agentNode, dependsOn: [] }],
    };
    const definition = { ...source, schemaVersion: 2, nodes: [loop], limits: { ...source.limits, maxNodes: 1 } } satisfies WorkflowDefinition;
    expect(missingWorkflowExperts(definition, [])).toEqual(["experiment-planner"]);
    expect(() => insertWorkflowModule({ ...definition, nodes: [], inputsSchema: [] }, definition)).toThrow("node limit");
  });

  it("isolates inverse-design module inputs and scientific result directories across repeated insertions", () => {
    const template = WORKFLOW_TEMPLATES.find((item) => item.id === "inverse-design")!;
    const source = template.definition;
    const target = { ...source, nodes: [], inputsSchema: [], limits: { ...source.limits, maxNodes: 24 } };
    const first = insertWorkflowModule(target, source);
    const second = insertWorkflowModule(first, source);
    expect(second.schemaVersion).toBe(2);
    expect(second.inputsSchema).toHaveLength(source.inputsSchema!.length * 2);
    expect(new Set(second.inputsSchema?.map((field) => field.key)).size).toBe(source.inputsSchema!.length * 2);
    expect(parseWorkflowDefinition(second)).toEqual(second);
    const firstDesign = second.nodes[1];
    const secondDesign = second.nodes[source.nodes.length + 1];
    if (firstDesign.kind !== "code" || secondDesign.kind !== "code") throw new Error("Expected code design nodes");
    expect(firstDesign.args?.join(" ")).toContain("inputs.module-run-inverse-design-experiments-1_input_1");
    expect(secondDesign.args?.join(" ")).toContain("inputs.module-run-inverse-design-experiments-2_input_1");
    const sim = second.nodes[2];
    if (sim.kind !== "code") throw new Error("Expected code simulation node");
    expect(sim.script).toContain("results/modules/module-run-inverse-design-experiments-1/thermal-conductivity/screening");
    expect(sim.script).not.toContain("workflows/modules/module-run-inverse-design-experiments-1/results/");
  });

  it("uses resilient relaxation, formula extraction, and MP limits across all 6 opening-remarks templates", () => {
    const ai4k = WORKFLOW_TEMPLATES.find((item) => item.id === "ai4kappa-screen")!.definition;
    const screenRelax = ai4k.nodes.find((n) => n.id === "screen_relax");
    expect(screenRelax?.kind).toBe("code");
    if (screenRelax?.kind === "code") {
      expect(screenRelax.script).toContain("workflow.start");
      expect(screenRelax.args).toContain("{{#inputs.target#}}");
      expect(ai4k.inputsSchema?.find((f) => f.key === "useDemoData")?.defaultValue).toBe(false);
    }

    const lit = WORKFLOW_TEMPLATES.find((item) => item.id === "literature-data")!.definition;
    const kappaNode = lit.nodes.find((n) => n.id === "kappa_analysis");
    if (kappaNode?.kind === "code") {
      expect(kappaNode.script).toContain("elif isinstance(parsed, list):");
      expect(kappaNode.script).toContain("except ImportError:");
      expect(kappaNode.script).toContain("_write_fallback_png");
    }

    const crystal = WORKFLOW_TEMPLATES.find((item) => item.id === "crystal-design")!.definition;
    const hullNode = crystal.nodes.find((n) => n.id === "hull_stability");
    expect(hullNode).toMatchObject({ kind: "code", timeoutSec: 1800 });
    const mpLoop = crystal.nodes.find((n) => n.id === "mp_subsystems_loop");
    if (mpLoop?.kind === "loop") {
      expect(mpLoop.bodyNodes[0]).toMatchObject({ kind: "tool", arguments: { num_results: 50 } });
    }

    const synth = WORKFLOW_TEMPLATES.find((item) => item.id === "synthesis-plan")!.definition;
    const synthCheck = synth.nodes.find((n) => n.id === "synth_check");
    if (synthCheck?.kind === "code") {
      expect(synthCheck.script).toContain("checked.returncode not in (0, 3)");
      expect(synthCheck.script).toContain("analogue_plan_sample.json");
    }
  });
});
