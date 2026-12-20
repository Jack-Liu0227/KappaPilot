"""Domain-independent project brief, controlled comparisons and immutable observations."""
from collections import defaultdict
import math
import statistics


def plan(ctx):
    values = ctx.inputs
    objects = [v.strip() for v in values["objects"].splitlines() if v.strip()]
    goals = values["objectives"]
    if not objects or len(objects) != len(set(objects)) or not isinstance(goals,dict) or not goals:
        raise ValueError("Provide unique objects and at least one objective")
    if set(goals.values()) - {"min","max"}:
        raise ValueError("Specify min or max for each objective")
    bounds = values["constraints"]
    if not isinstance(bounds,dict):
        raise ValueError("Use a mapping of constraint names to intervals")
    for limits in bounds.values():
        if (not isinstance(limits,list) or len(limits)!=2 or any(
                n is not None and (type(n) not in (float,int) or not math.isfinite(n)) for n in limits)
                or None not in limits and limits[0]>limits[1]):
            raise ValueError("Use ordered lower and upper bounds")
    variables = values["variables"]
    links = values["relations"]
    units = values["units"]
    if not isinstance(units, dict) or set(units) - set(goals) or any(
            not isinstance(u, str) or not u.strip() for u in units.values()):
        raise ValueError("Supply nonempty units keyed by objective")
    if not isinstance(values["conditions"], dict) or not isinstance(variables, list) or not isinstance(links, list):
        raise ValueError("Expected conditions as an object and variables and relations as arrays")
    by_id = {name: {"id": name, "type": "ResearchObject", "relations": []} for name in objects}
    for link in links:
        if (not isinstance(link, dict) or link.get("from") not in by_id or link.get("to") not in by_id
                or link["from"] == link["to"] or not isinstance(link.get("kind"), str) or not link["kind"].strip()):
            raise ValueError("Each relation needs two distinct project objects and a kind")
        by_id[link["from"]]["relations"].append({"kind": link["kind"], "to": link["to"]})
    seen = set()
    for var in variables:
        name = var.get("name") if isinstance(var, dict) else None
        if not isinstance(name, str) or not name.strip() or name in seen:
            raise ValueError("Each variable needs a unique name")
        seen.add(name)
        kind = var.get("kind")
        if kind in ("number", "integer"):
            limits = var.get("bounds")
            if (not isinstance(limits, list) or len(limits) != 2 or any(
                    type(n) not in (int, float) or not math.isfinite(n) or
                    kind == "integer" and type(n) != int for n in limits) or limits[0] > limits[1]):
                raise ValueError("Provide two ordered bounds of the declared variable type")
        elif kind == "category":
            choices = var.get("choices")
            if (not isinstance(choices, list) or not choices or any(
                    not isinstance(c, str) or not c.strip() for c in choices) or len(choices) != len(set(choices))):
                raise ValueError("A category needs distinct nonempty string choices")
        else:
            raise ValueError("Use number, integer or category variables")
    stages = ["Verify sources and define units and conditions", "Profile and validate observations",
              "Fit a baseline and inspect holdout errors", "Screen feasible alternatives",
              "Review a controlled experiment and return independent observations"]
    ctx.save("project.json", {"schemaVersion":1,"type":"ResearchProject","id":ctx.id,"question":values["question"],
             "objects":list(by_id.values()),"units":units,"conditions":values["conditions"],
             "designSpace":{"type":"DesignSpace","variables":variables,"constraints":bounds},"objectives":goals,"proposedStages":stages})
    return {"summary":"# "+values["question"]+"\n\nProposed steps for "+", ".join(objects)+"\n\n"+
            "\n".join(f"{i}. {s}" for i,s in enumerate(stages,1))}


def experiment(ctx):
    params, rows = ctx.inputs, ctx.rows()
    ids = [r[params["idColumn"]].strip() for r in rows]
    n = params["replicates"]
    if (not all(ids) or len(set(ids)) != len(ids) or params["control"] in ids
            or type(n) != int or not 1 <= n <= 100):
        raise ValueError("Use distinct nonempty identifiers, a separate control and 1 to 100 replicates")
    if not isinstance(params["conditions"],dict) or not params["conditions"]:
        raise ValueError("Specify the measurement conditions as a JSON object")
    sheet = []
    for index, name in enumerate([params["control"], *ids]):
        for k in range(n):
            sheet.append({"protocol":ctx.id, "sample":f"{ctx.id[:12]}-{index}-{k+1}", "object":name,
                          "role":"control" if not index else "candidate", "property":params["property"],
                          "unit":params["unit"],"value":"","uncertainty":"","evidence":""})
    ctx.save("protocol.json",{"type":"Experiment","schemaVersion":1,"id":ctx.id,"execution":"unexecuted",
             "samples":sheet,"conditions":params["conditions"],"candidates":ctx.track(ctx.file(params["table"]))})
    ctx.csv("measurements.csv", list(sheet[0]), sheet)
    return {"summary":f"# Proposed experiment\n\nCompare {len(ids)} candidates and control {params['control']} "
            f"under matched conditions. Collect {n} independent replicates per arm for {params['property']} "
            f"({params['unit']}). Record failures separately and review uncertainty before deciding.",
            "limitations":["Verify the protocol, control and replication budget before any experiment."]}


def feedback(ctx):
    protocol = ctx.load("protocol")
    if protocol.get("type") != "Experiment" or protocol["execution"] != "unexecuted":
        raise ValueError("Expected a proposed protocol")
    ctx.verify(protocol["candidates"])
    conditions = protocol["conditions"]
    expected = {r["sample"]:r for r in protocol["samples"]}
    observations, prior, number = [], None, 1
    if "previous" in ctx.inputs:
        previous = ctx.load("previous")
        if previous["type"] != "Campaign" or previous["conditions"] != conditions:
            raise ValueError("Do not pool different experimental conditions")
        for ref in previous["evidence"]:
            ctx.verify(ref)
        prior = ctx.track(ctx.file(ctx.inputs["previous"]))
        number = previous["round"]+1
        observations = list(previous["observations"])
    seen = {r["sample"] for r in observations}
    count = 0
    for row in ctx.rows("measurements"):
        sample = row["sample"]
        if sample not in expected or any(row.get(k)!=v for k,v in expected[sample].items() if k not in {"value","uncertainty","evidence"}):
            raise ValueError("Measurement differs from the frozen sample, units or protocol")
        if not row["value"].strip():
            continue
        if sample in seen or not row["evidence"].strip():
            raise ValueError("Each observation needs a new sample and evidence file")
        if observations and any(row[k]!=observations[0][k] for k in ("property","unit")):
            raise ValueError("Incompatible measurement property or unit")
        value = float(row["value"])
        error = float(row["uncertainty"]) if row["uncertainty"].strip() else None
        if not math.isfinite(value) or error is not None and (not math.isfinite(error) or error < 0):
            raise ValueError("Invalid value or uncertainty")
        evidence = ctx.track(ctx.file(row["evidence"]))
        observations.append({**row,"type":"Observation","origin":"measured","value":value,"uncertainty":error,
                             "round":number,"conditions":conditions,"evidence":evidence})
        count += 1
        seen.add(sample)
    if not count:
        raise ValueError("No new measurements supplied")
    groups = defaultdict(list)
    for row in observations:
        groups[(row["object"],row["role"])].append(row["value"])
    summary = [{"object":key[0],"role":key[1],"count":len(v),"mean":statistics.fmean(v),
                "sample_sd":statistics.stdev(v) if len(v)>1 else "", "unit":observations[0]["unit"]} for key,v in groups.items()]
    ctx.csv("summary.csv",list(summary[0]),summary)
    ctx.save("round.json",{"schemaVersion":1,"type":"Campaign","round":number,"conditions":conditions,"previous":prior,
                          "observations":observations,"evidence":list(ctx.sources.values())})
    return {"summary":f"# Round {number}\n\n{count} new observations. {len(observations)} total. "
            "Inspect the independent replicate counts and controls before refitting or comparing groups."}


def run(ctx):
    return {"core.plan":plan,"core.experiment":experiment,"core.feedback":feedback}[ctx.tool["id"]](ctx)
