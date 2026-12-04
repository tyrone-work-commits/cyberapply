import argparse
import json
import sys
import tomllib
from pathlib import Path

from .pipeline import bounded_text, prepare_packet, run_discovery


def main(argv=None):
    parser = argparse.ArgumentParser(description="Hunt: lightweight, read-only threat-modeling discovery.")
    parser.add_argument("--root", default=".hunt", help="Private local output root; never a public Actions artifact.")
    sub = parser.add_subparsers(dest="command", required=True)
    discover = sub.add_parser("discover", help="Read configured public boards; API/model spending is disabled.")
    discover.add_argument("--owner", required=True)
    discover.add_argument("--config", default="hunt_agent/config.toml")
    discover.add_argument("--resume", help="Existing owner run ID; recheck posting freshness without repeating source scans.")
    prepare = sub.add_parser("prepare", help="Build an unsent review packet from private text/JSON exports.")
    for name in ("owner", "run", "job", "cv", "library", "questions"):
        prepare.add_argument("--" + name, required=True)
    tailor = sub.add_parser("tailor", help="Map exact job requirements to CV evidence and create a source-preserving draft.")
    for name in ("owner", "run", "job", "cv"):
        tailor.add_argument("--" + name, required=True)
    tailor.add_argument("--ledger", help="Optional private per-job owner-verified evidence ledger.")
    tailor.add_argument("--requirements", help="Optional JSON array of exact requirement excerpts from this posting.")
    documents = sub.add_parser("export-documents", help="Render a private draft locally; optional document packages required.")
    for name in ("owner", "run", "version"):
        documents.add_argument("--" + name, required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == "discover":
            config = tomllib.loads(bounded_text(args.config))
            path, state = run_discovery(args.root, args.owner, config, run_id=args.resume)
            print(json.dumps({"run": state["id"], "status": state["status"], "candidates": len(state["jobs"]),
                              "confirmed_matches": len(state.get("shortlist", [])), "cost": state["cost"],
                              "report": str((path / "report.html").resolve())}, indent=2))
        elif args.command == "prepare":
            path = prepare_packet(args.root, args.owner, args.run, args.job, args.cv, args.library, args.questions)
            print("Unsent review packet: " + str(path.resolve()))
        elif args.command == "tailor":
            from .tailoring import tailor
            path = tailor(args.root, args.owner, args.run, args.job, args.cv, ledger_path=args.ledger, requirements_path=args.requirements)
            print("Private draft and evidence review: " + str(path.resolve()))
        else:
            from .documents import export_documents
            path = export_documents(args.root, args.owner, args.run, args.version)
            print("Private draft documents: " + str(path.resolve()))
        return 0
    except (ValueError, OSError, KeyError, TypeError) as exc:
        # No input contents or secrets printed; private originals remain untouched.
        print(f"Hunt stopped safely ({type(exc).__name__}). Check inputs/configuration; saved outputs are retained.", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
