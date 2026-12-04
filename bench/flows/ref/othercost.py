#!/usr/bin/env python3
"""Token use per kata dir for non-Claude lanes: Codex rollouts and OpenCode sessions.

Both benchmark arms land in the same OpenCode usage store:
  * plain arm: `opencode run` in the kata dir;
  * Paseo arm: the bench daemon's OpenCode provider, same global data dir
    (~/.local/share/opencode/opencode.db).
The bench daemon sets XDG_STATE_HOME=~/.paseo/opencode-state, but that only holds
OpenCode state (pty/locks), not the usage database. We still probe it in case a
future OpenCode version moves the DB.

Usage: othercost.py <dir>...   (dirs relative to ~/Work/katas). Prints JSON.
"""
import glob
import json
import os
import sqlite3
import sys

HOME = os.path.expanduser("~")


def _norm_path(p):
    if not p:
        return ""
    s = os.path.normcase(os.path.normpath(p)).replace("\\", "/").rstrip("/")
    return s


def inside(cwd, root):
    c = _norm_path(cwd)
    r = _norm_path(root)
    return bool(c and r and (c == r or c.startswith(r + "/")))


def db_paths():
    """Every OpenCode DB that could hold this benchmark's sessions, read-only."""
    cands = []
    if os.environ.get("OPENCODE_DB"):
        cands.append(os.environ["OPENCODE_DB"])
    data_home = os.environ.get("XDG_DATA_HOME") or os.path.join(HOME, ".local", "share")
    cands.append(os.path.join(data_home, "opencode", "opencode.db"))
    # Daemon state home named in the bench config (usually no DB here).
    cands.append(os.path.join(HOME, ".paseo", "opencode-state", "opencode", "opencode.db"))
    # Paseo's per-home OpenCode area and any nested DB the daemon may create.
    for base in (os.path.join(HOME, ".paseo-bench", "opencode-home"), os.path.join(HOME, ".paseo-bench")):
        cands.extend(glob.glob(os.path.join(base, "**", "opencode.db"), recursive=True))
    seen, out = set(), []
    for p in cands:
        if not p or not os.path.exists(p):
            continue
        key = os.path.realpath(p)
        if key in seen:
            continue
        seen.add(key)
        out.append(p)
    return out


def codex(root):
    out = []
    for f in sorted(glob.glob(os.path.join(HOME, ".codex", "sessions", "*", "*", "*", "rollout-*.jsonl"))):
        meta, last, model = None, None, None
        with open(f, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if '"session_meta"' not in line and '"token_count"' not in line and '"turn_context"' not in line:
                    continue
                try:
                    j = json.loads(line)
                except ValueError:
                    continue
                p = j.get("payload") or {}
                if j.get("type") == "session_meta":
                    meta = p
                elif j.get("type") == "turn_context":
                    model = p.get("model") or model
                elif p.get("type") == "token_count" and p.get("info"):
                    tot = p["info"].get("total_token_usage")
                    if tot:
                        last = tot
        if meta and inside(meta.get("cwd"), root) and last:
            out.append({"file": os.path.basename(f), "model": model, **last})
    return out


def _model_key(raw):
    """Return (price_key, provider, model, variant) from session_v2.model JSON."""
    if not raw:
        return None, None, None, None
    try:
        parsed = json.loads(raw) if isinstance(raw, str) else raw
    except ValueError:
        parsed = None
    if isinstance(parsed, dict):
        provider = parsed.get("providerID")
        model = parsed.get("id")
        variant = parsed.get("variant")
        if provider and model:
            return f"{provider}/{model}", provider, model, variant
        if model:
            return model, None, model, variant
    return str(raw), None, str(raw), None


def opencode_from_db(db, root):
    c = sqlite3.connect("file:" + db + "?mode=ro", uri=True)
    out = []
    try:
        rows = c.execute(
            "select id, directory, model, cost, tokens_input, tokens_output, tokens_reasoning, "
            "tokens_cache_read, tokens_cache_write, idle_outcome, parent_id, title, time_created "
            "from session_v2"
        ).fetchall()
    except sqlite3.Error:
        rows = []
    for sid, directory, model, cost, ti, to, tr, cr, cw, outcome, parent, title, created in rows:
        if not inside(directory, root):
            continue
        key, provider, model_id, variant = _model_key(model)
        out.append({
            "session": sid,
            "model": key,
            "provider": provider,
            "modelId": model_id,
            "variant": variant,
            "parent": parent,
            "title": title,
            "cost": cost or 0,
            "input": ti or 0,
            "output": to or 0,
            "reasoning": tr or 0,
            "cacheRead": cr or 0,
            "cacheWrite": cw or 0,
            "outcome": outcome,
            "time": created,
            "db": db,
        })
    if out:
        c.close()
        return out
    # OpenCode 1.x fallback.
    try:
        sessions = c.execute("select id, directory from session").fetchall()
    except sqlite3.Error:
        c.close()
        return []
    for sid, directory in sessions:
        if not inside(directory, root):
            continue
        tot = {"session": sid, "model": None, "provider": None, "modelId": None, "variant": None,
               "parent": None, "title": None, "cost": 0.0, "input": 0, "output": 0, "reasoning": 0,
               "cacheRead": 0, "cacheWrite": 0, "outcome": None, "time": None, "db": db}
        for (data,) in c.execute("select data from message where session_id = ?", (sid,)):
            try:
                m = json.loads(data)
            except ValueError:
                continue
            if m.get("role") != "assistant":
                continue
            tot["modelId"] = m.get("modelID") or tot["modelId"]
            tot["provider"] = m.get("providerID") or tot["provider"]
            tot["model"] = f"{tot['provider']}/{tot['modelId']}" if tot["provider"] and tot["modelId"] else tot["modelId"]
            tot["cost"] += m.get("cost") or 0
            t = m.get("tokens") or {}
            tot["input"] += t.get("input") or 0
            tot["output"] += t.get("output") or 0
            tot["reasoning"] += t.get("reasoning") or 0
            cache = t.get("cache") or {}
            tot["cacheRead"] += cache.get("read") or 0
            tot["cacheWrite"] += cache.get("write") or 0
        out.append(tot)
    c.close()
    return out


def opencode(root):
    by_id = {}
    for db in db_paths():
        try:
            rows = opencode_from_db(db, root)
        except sqlite3.Error:
            continue
        for row in rows:
            by_id[row["session"]] = row
    return sorted(by_id.values(), key=lambda r: (r.get("time") or 0, r["session"]))


res = {}
for d in sys.argv[1:]:
    root = os.path.join(HOME, "Work/katas", d)
    res[d] = {"codex": codex(root), "opencode": opencode(root)}
print(json.dumps(res, indent=1))
