#!/usr/bin/env python3
"""Temporary, read-only AI-001 evaluation. No application/database calls."""
import csv
import hashlib
import html
import json
import os
import random
import re
import secrets
import statistics
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
ENDPOINT = "https://api.openai.com/v1/chat/completions"
MODELS = {
    "gpt-4.1-mini": None,  # preserve production's non-reasoning request
    "gpt-6-luna": "none",
    "gpt-6.1-terra": "none",
    "gpt-6.2-sol": "low",  # this model rejects none
}
CAP = 1600
EXPECTED = {"EN-YO": 10, "YO-EN": 5, "ORTHOGRAPHY": 10, "VOCABULARY": 5,
            "NUMBERS": 5, "CULTURE": 5, "CONVERSATION": 5, "GRAMMAR": 5}
SCORES = ["translation_accuracy_0_to_5", "diacritics_0_to_5",
          "grammar_0_to_5", "naturalness_0_to_5", "culture_0_to_5",
          "instructions_0_to_5", "critical_error_yes_no", "reviewer_notes"]
MASK = re.compile(r"gpt-(?:4\.1-mini|6-luna|6\.1-terra|6\.2-sol)(?:-\d{4}-\d{2}-\d{2})?", re.I)

def load_inputs():
    source = (ROOT / "user-service/src/routes/chatRoutes/yorubaPrompt.ts").read_text(encoding="utf-8")
    match = re.search(r'export const yorubaSystemPrompt:\s*string\s*=\s*("(?:\\.|[^"\\])*")\s*;', source)
    if not match:
        raise RuntimeError("Could not parse the current exported system prompt")
    system = json.loads(match.group(1))
    tests = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))
    counts = {c: sum(t["category"] == c for t in tests) for c in EXPECTED}
    if len(tests) != 50 or counts != EXPECTED or len({t["id"] for t in tests}) != 50:
        raise RuntimeError("Invalid benchmark case set")
    if any(not t["prompt"].strip() for t in tests):
        raise RuntimeError("Empty case")
    return system, tests

def payload_for(system, case, model):
    payload = {"model": model, "messages": [{"role": "system", "content": system},
               {"role": "user", "content": case["prompt"]}], "max_completion_tokens": CAP}
    if MODELS[model] is not None:
        payload["reasoning_effort"] = MODELS[model]
    return payload

def call_model(key, system, case, model):
    payload = payload_for(system, case, model)
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    started = time.monotonic()
    for attempt in range(1, 4):
        req = urllib.request.Request(ENDPOINT, data=data, method="POST", headers={
            "Authorization": "Bearer " + key, "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=75) as response:
                result = json.load(response)
            choice = result["choices"][0]
            reply = choice["message"].get("content")
            finish = choice.get("finish_reason")
            if not isinstance(reply, str) or not reply.strip():
                reply = ""
                status = "EMPTY_RESPONSE"
            elif finish != "stop":
                status = "TRUNCATED" if finish == "length" else "NONSTANDARD_FINISH"
            else:
                status = "OK"
            usage = result.get("usage") or {}
            return {"status": status, "response": reply, "finish_reason": finish or "",
                    "resolved_model": result.get("model", ""), "attempts": attempt,
                    "latency_seconds": round(time.monotonic() - started, 3),
                    "input_tokens": usage.get("prompt_tokens", ""),
                    "cached_input_tokens": (usage.get("prompt_tokens_details") or {}).get("cached_tokens", ""),
                    "output_tokens": usage.get("completion_tokens", ""),
                    "reasoning_tokens": (usage.get("completion_tokens_details") or {}).get("reasoning_tokens", "")}
        except urllib.error.HTTPError as exc:
            code = exc.code
            # Never print upstream bodies, request headers, keys, or actual prompt.
            exc.close()
            if code in (429, 500, 502, 503, 504) and attempt < 3:
                time.sleep(5 * attempt + random.random())
                continue
            return {"status": f"HTTP_{code}", "response": "", "attempts": attempt,
                    "latency_seconds": round(time.monotonic() - started, 3)}
        except (TimeoutError, OSError, ValueError, KeyError, IndexError, TypeError):
            # Avoid retrying uncertain network timeouts that could already have been billed.
            return {"status": "TRANSPORT_OR_RESPONSE_ERROR", "response": "", "attempts": attempt,
                    "latency_seconds": round(time.monotonic() - started, 3)}
    raise AssertionError("unreachable")

def per_model(model, key, system, cases, caller):
    rows = []
    blocked = None
    for case in cases:
        result = ({"status": "SKIPPED_AFTER_" + blocked, "response": "", "attempts": 0}
                  if blocked else caller(key, system, case, model))
        rows.append({"model": model, **case, **result})
        if result["status"] in ("HTTP_400", "HTTP_401", "HTTP_403", "HTTP_404", "HTTP_429"):
            blocked = result["status"]
    # No model names or model-specific progress in the job log.
    return rows

def safe_cell(v):
    text = str(v if v is not None else "")
    # Neutralize spreadsheet formula injection without changing normal text.
    return "'" + text if text.lstrip().startswith(("=", "+", "-", "@")) or text.startswith(("\t", "\r")) else text

def csv_write(file, fields, rows):
    with file.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            writer.writerow({field: safe_cell(row.get(field, "")) for field in fields})

def write_reports(root, system, tests, rows, mapping):
    blind = root / "blind"
    reveal = root / "reveal"
    blind.mkdir(parents=True, exist_ok=True)
    reveal.mkdir(parents=True, exist_ok=True)
    by_key = {(r["id"], mapping[r["model"]]): r for r in rows}
    if len(by_key) != len(tests) * len(MODELS):
        raise RuntimeError("Missing or duplicated result rows")
    letters = sorted(mapping.values())
    blind_rows = []
    sections = []
    for case in tests:
        cells = []
        for label in letters:
            r = by_key[(case["id"], label)]
            # Redact exact tested model IDs if a model unexpectedly self-identifies.
            response = MASK.sub("[model ID hidden]", r["response"])
            blind_rows.append({"id": case["id"], "category": case["category"],
                               "prompt": case["prompt"], "candidate": label,
                               "status": r["status"], "response": response})
            cells.append("<article><h3>Candidate " + label + "</h3><p class='status'>" +
                         html.escape(r["status"]) + "</p><pre>" + html.escape(response) +
                         "</pre></article>")
        sections.append("<section><h2>" + html.escape(case["id"] + " — " + case["category"]) +
                        "</h2><p class='prompt'>" + html.escape(case["prompt"]) +
                        "</p><div class='grid'>" + "".join(cells) + "</div></section>")
    csv_write(blind / "blind-scoring.csv", ["id", "category", "prompt", "candidate", "status", "response"] + SCORES, blind_rows)
    (blind / "blind-review.html").write_text(
        """<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <title>AI-001 | Ọ̀rẹ́ blind model review</title><style>
        *{box-sizing:border-box}body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#f1f5f9;color:#17293f}
        main{max-width:1600px;margin:auto;padding:24px}header{background:#062753;color:#fff;border-radius:16px;padding:24px;margin-bottom:20px}
        h1,h2,h3{margin:0 0 10px}section{margin:20px 0;padding:18px;background:#fff;border-radius:14px;border:1px solid #d9e2eb}
        .prompt{font-weight:600}.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
        article{border:1px solid #d9e2eb;border-radius:10px;padding:12px;min-width:0;background:#fafcff}
        pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;margin:0}.status{font-size:12px;color:#546779}
        @media(max-width:1100px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
        @media(max-width:600px){.grid{grid-template-columns:1fr}main{padding:12px}}
        @media print{body{background:white}section{break-inside:avoid}.grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
        </style><main><header><h1>Ọ̀rẹ́ Yorùbá model comparison</h1><p>50 cases · four anonymized candidates. Review responses here and record scores in blind-scoring.csv before opening the separate model key.</p></header>"""
        + "".join(sections) + "</main></html>", encoding="utf-8")
    (blind / "README.txt").write_text(
        "AI-001 BLIND REVIEW\n"
        "Open blind-review.html locally for side-by-side replies, or blind-scoring.csv in Excel.\n"
        "Score each successful response independently on applicable dimensions: 0=wrong, 1=poor, "
        "2=weak, 3=adequate, 4=good, 5=excellent. Leave truly inapplicable criteria blank; "
        "mark critical errors (meaning/tones/cultural misinformation) YES and explain.\n"
        "Suggested weights: translation 35%, diacritics 25%, grammar 15%, naturalness 15%, "
        "culture 5%, instructions 5%. For N/A criteria, normalize by applicable weights. "
        "Do not treat transport errors, empty responses or truncation as scored linguistic evidence; "
        "flag them separately and do not rank incomplete candidates as if complete.\n"
        "Save reviewer scores before opening the separate model-key artifact. "
        "Compare independent native-speaker judgments and resolve disagreements.\n"
        "Model names are deliberately withheld; exact tested IDs in a reply are redacted. "
        "The prompts are identical and fresh for each request. This is a single sample per case; "
        "repeat disputed cases before selecting a model.\n", encoding="utf-8")
    csv_write(reveal / "model-key.csv", ["candidate", "requested_model", "reasoning_effort"],
              [{"candidate": label, "requested_model": model,
                "reasoning_effort": MODELS[model] or "not sent (baseline)"} for model, label in sorted(mapping.items(), key=lambda x: x[1])])
    metrics_fields = ["id", "category", "candidate", "model", "resolved_model", "status",
                      "finish_reason", "attempts", "latency_seconds", "input_tokens",
                      "cached_input_tokens", "output_tokens", "reasoning_tokens"]
    csv_write(reveal / "performance.csv", metrics_fields,
              [{**r, "candidate": mapping[r["model"]]} for r in rows])
    summaries = []
    for model, label in sorted(mapping.items(), key=lambda x: x[1]):
        group = [r for r in rows if r["model"] == model]
        good = [r for r in group if r["status"] == "OK"]
        def total(field):
            return sum(r[field] for r in group if isinstance(r.get(field), int))
        summaries.append({"candidate": label, "model": model, "successful": len(good),
                          "total": len(group), "median_success_latency_seconds": round(statistics.median(
                          [r["latency_seconds"] for r in good]), 3) if good else "",
                          "input_tokens": total("input_tokens"), "cached_input_tokens": total("cached_input_tokens"),
                          "output_tokens": total("output_tokens"), "reasoning_tokens": total("reasoning_tokens")})
    csv_write(reveal / "model-summary.csv", list(summaries[0]), summaries)
    (reveal / "benchmark-metadata.json").write_text(json.dumps({
        "prompt_sha256": hashlib.sha256(system.encode("utf-8")).hexdigest(),
        "commit": os.environ.get("GITHUB_SHA", "local-self-test"),
        "endpoint": ENDPOINT, "max_completion_tokens": CAP,
        "cases": len(tests), "candidates": len(MODELS),
        "expected_responses": len(tests)*len(MODELS),
        "reasoning_settings": MODELS, "notes": "One request per prompt/model; retries limited for HTTP 429/5xx. Latency includes retries. Token counts are observed API usage, not actual invoiced cost."
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    return sum(r["status"] == "OK" for r in rows)

def main():
    system, tests = load_inputs()
    out = Path(os.environ.get("AI001_OUTPUT_DIR", "ai001-output"))
    # Use an unbiased mapping unique to each run; no key in the blind artifact.
    shuffled = list(MODELS)
    secrets.SystemRandom().shuffle(shuffled)
    mapping = dict(zip(shuffled, "ABCD"))
    is_mock = "--self-test" in sys.argv
    if is_mock:
        def mock(_key, system, case, model):
            p = payload_for(system, case, model)
            assert len(p["messages"]) == 2 and p["messages"][1]["content"] == case["prompt"]
            assert p["messages"][0]["content"] == system and p["model"] == model
            assert p.get("reasoning_effort") == MODELS[model]
            return {"status": "OK", "response": "Ẹ káàárọ̀. [Good morning.]",
                    "finish_reason": "stop", "resolved_model": model, "attempts": 1,
                    "latency_seconds": 0.01, "input_tokens": 100, "output_tokens": 10}
        key, caller = "", mock
    else:
        key = os.environ.get("ZABBOT_STAGING_OPENAI_API_KEY", "").strip()
        if not key:
            sys.exit("Missing required GitHub Actions secret ZABBOT_STAGING_OPENAI_API_KEY. No OpenAI calls made.")
        caller = call_model
    with ThreadPoolExecutor(max_workers=len(MODELS)) as executor:
        batches = [executor.submit(per_model, model, key, system, tests, caller) for model in MODELS]
        rows = [row for batch in batches for row in batch.result()]
    successful = write_reports(out, system, tests, rows, mapping)
    print(f"AI-001: {successful}/{len(rows)} complete replies; review artifacts written.")
    if is_mock:
        with (out / "blind" / "blind-scoring.csv").open(encoding="utf-8-sig") as f:
            score_rows = list(csv.DictReader(f))
        assert len(score_rows) == 200 and len({r["id"] for r in score_rows}) == 50
        assert {r["candidate"] for r in score_rows} == set("ABCD")
        for file in (out / "blind").iterdir():
            assert not MASK.search(file.read_text(encoding="utf-8-sig")), f"Unblinded file: {file.name}"
        assert len(list((out / "reveal").iterdir())) == 4
        assert successful == 200
        print("SELF-TEST PASS: payloads, 50×4 response matrix, report shape and blinding.")
    if successful != len(rows):
        sys.exit("Incomplete benchmark: see artifacts for provider errors or truncation; do not choose a winner yet.")

if __name__ == "__main__":
    main()
