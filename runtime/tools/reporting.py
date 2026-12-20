"""Evidence-backed reports and portable vector plots."""
import math
from html import escape
from urllib.parse import quote
import os


def run(ctx):
    if ctx.tool["id"]=="core.report":
        record = ctx.load("receipt")
        if record["type"]!="ResearchRun" or record["status"] not in {"completed","partial"}:
            raise ValueError("A completed or partial run is required")
        for ref in record["sources"]:
            ctx.verify(ref)
        links = []
        for name,ref in record["artifacts"].items():
            path = ctx.verify(ref)
            target = quote(os.path.relpath(path,ctx.out).replace(os.sep,"/"))
            links.append(f"- [{name}]({target})")
        ctx.save("evidence.json",{"type":"Evidence","schemaVersion":1,"run":record["runId"],
                                  "sources":list(ctx.sources.values())})
        text = ctx.verify(record["artifacts"]["summary.md"]).read_text(encoding="utf-8")
        lines = ["# "+ctx.inputs["title"],"",f"{record['tool']} v{record['version']} · {record['status']} · {record['runId']}",
                 "",text,"","## Limitations","",*["- "+s for s in record["limitations"]],"","## Verified files","",*links]
        (ctx.out / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
        return {"summary":"\n".join(lines),"status":record["status"],"limitations":record["limitations"]}
    x,y = ctx.inputs["x"],ctx.inputs["y"]
    points = [(float(r[x]),float(r[y])) for r in ctx.rows()]
    if not all(math.isfinite(v) for p in points for v in p):
        raise ValueError("Coordinates must be finite")
    axes = list(zip(*points))
    lo, hi = [min(a) for a in axes], [max(a) for a in axes]
    def scale(v,i):
        return (v-lo[i])/(hi[i]-lo[i]) if hi[i]!=lo[i] else .5
    svg = ['<svg xmlns="http://www.w3.org/2000/svg" width="800" height="520" viewBox="0 0 800 520" font-family="sans-serif" fill="#172c46">',
           '<rect width="800" height="520" fill="white"/>',
           f'<text x="100" y="37" font-size="22">{escape(y)} vs {escape(x)}</text>']
    for i in range(6):
        xx,yy = 100+130*i,440-74*i
        svg.extend([f'<path d="M100 {yy}H750 M{xx} 70V440" stroke="#d4dee7"/>',
                    f'<text x="{xx}" y="464" text-anchor="middle">{lo[0]+i*(hi[0]-lo[0])/5:.4g}</text>',
                    f'<text x="90" y="{yy+5}" text-anchor="end">{lo[1]+i*(hi[1]-lo[1])/5:.4g}</text>'])
    svg.extend(f'<circle cx="{100+650*scale(a,0):.3f}" cy="{440-370*scale(b,1):.3f}" r="4" fill="#007f86" opacity=".72"/>' for a,b in points)
    svg.extend([f'<text x="425" y="499" text-anchor="middle">{escape(x)}</text>',
                f'<text transform="translate(21 255) rotate(-90)" text-anchor="middle">{escape(y)}</text>', '</svg>'])
    (ctx.out/"figure.svg").write_text("\n".join(svg),encoding="utf-8")
    return {"summary":f"# Scatter plot\n\n{len(points)} rows.\n\n![Data](figure.svg)"}
