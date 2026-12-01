"""Server side of what the app stores require for chat apps: agreeing to the rules on sign-up,
blocking people, reporting messages and people, and the admins' word filter.
Run:  python tests/test_safety_server.py"""

import asyncio
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tests"))
sys.path.insert(0, ROOT)
DB = None

from test_server import C, free_port  # noqa: E402
from test_features_server import run_server  # noqa: E402


async def expect_quiet(c, kind, seconds=0.6, **match):
    try:
        m = await c.wait_for(kind, timeout=seconds, **match)
    except (asyncio.TimeoutError, TimeoutError):
        return
    raise AssertionError(f"didn't expect {m}")


async def main(port):
    # signing up needs the rules agreed to; the hello carries them (and the contact) for the login screen
    c = await C(port).open()
    c.send(t="login", user="newbie", **{"pass": "secret"})
    m = await c.wait_for("login_fail")
    assert m.get("need_rules") and "zero tolerance" in m["rules"], m
    c.send(t="login", user="newbie", accept_rules=True, **{"pass": "secret"})
    await c.wait_for("login_ok")
    raw = await C(port).open()                       # hello was read by open(); check it again directly
    import json
    r, w = await asyncio.open_connection("127.0.0.1", port)
    hello = json.loads(await r.readline())
    assert "rules" in hello and "safety" in hello["features"]
    w.close()

    boss = await C(port).open()
    ok = await boss.login("boss")
    assert ok["blocked"] == [] and ok["reports"] == 0
    amy = await C(port).open()
    await amy.login("amy")
    bob = await C(port).open()
    await bob.login("bob")

    # ---- blocking
    amy.send(t="friend_request", to="bob")
    await amy.wait_for("notice", contains="Friend request sent")
    bob.send(t="friend_respond", user="amy", accept=True)
    await amy.wait_for("friends")
    amy.send(t="block", user="bob")
    friends = await amy.wait_for("friends")
    assert all(f["name"] != "bob" for f in friends["friends"])             # the friendship ends
    m = await amy.wait_for("blocked")
    assert m["names"] == ["bob"]
    bob.send(t="dm", to="amy", text="hey")
    assert "can't message" in (await bob.wait_for("error"))["msg"]
    amy.send(t="dm", to="bob", text="hey")
    assert "unblock" in (await amy.wait_for("error"))["msg"]
    bob.send(t="friend_request", to="amy")
    assert "can't send" in (await bob.wait_for("error"))["msg"]
    bob.send(t="msg", room="#general", text="bob talks")
    await boss.wait_for("msg", text="bob talks")
    await expect_quiet(amy, "msg", text="bob talks")                          # amy doesn't get it
    amy.send(t="history", room="#general")
    h = await amy.wait_for("history")
    assert not any(x["user"] == "bob" for x in h["messages"])
    boss.send(t="history", room="#general")
    assert any(x["user"] == "bob" for x in (await boss.wait_for("history"))["messages"])
    amy.send(t="block", user="bob", on=False)
    assert (await amy.wait_for("blocked"))["names"] == []
    bob.send(t="dm", to="amy", text="hi again")
    await amy.wait_for("dm", text="hi again")

    # ---- reports: moderators hear about them, see them, and can delete the message
    bob.send(t="msg", room="#general", text="something nasty")
    nasty = await amy.wait_for("msg", text="something nasty")
    amy.send(t="report", id=nasty["id"], reason="mean")
    assert "moderators" in (await amy.wait_for("notice"))["msg"]
    assert (await boss.wait_for("report_count"))["count"] == 1
    amy.send(t="report", user="bob", reason="keeps being mean")
    assert (await boss.wait_for("report_count"))["count"] == 2
    amy.send(t="report", user="amy")
    assert "yourself" in (await amy.wait_for("error"))["msg"]
    bob.send(t="admin", cmd="reports")                                       # not for everyone
    assert "admins" in (await bob.wait_for("error"))["msg"]
    boss.send(t="admin", cmd="reports")
    reps = (await boss.wait_for("reports"))["reports"]
    assert [x["user"] for x in reps] == ["bob", "bob"] and reps[1]["text"] == "something nasty"
    assert reps[1]["by"] == "amy" and reps[1]["reason"] == "mean" and reps[1]["conv"] == "#general"
    boss.send(t="admin", cmd="report_close", id=reps[1]["id"], action="delete")
    await amy.wait_for("msg_deleted", id=nasty["id"])
    left = await boss.wait_for("reports")
    assert len(left["reports"]) == 1 and left["count"] == 1
    boss.send(t="admin", cmd="report_close", id=left["reports"][0]["id"], action="dismiss")
    assert (await boss.wait_for("reports"))["count"] == 0
    boss.send(t="admin", cmd="report_close", id=left["reports"][0]["id"])
    assert "already" in (await boss.wait_for("error"))["msg"]

    # ---- the word filter: mask, then refuse
    boss.send(t="admin", cmd="filter_set", words="badword, worse thing", mode="mask")
    await boss.wait_for("filter", mode="mask")
    bob.send(t="msg", room="#general", text="a badword and a Worse Thing but not badwords")
    m = await amy.wait_for("msg")
    assert m["text"] == "a b****** and a W********** but not badwords", m["text"]
    boss.send(t="admin", cmd="filter_set", words="badword", mode="block")
    await boss.wait_for("filter", mode="block")
    bob.send(t="msg", room="#general", text="badword!")
    assert "isn't allowed" in (await bob.wait_for("error"))["msg"]
    bob.send(t="msg", room="#general", text="fine message")
    fine = await bob.wait_for("msg", text="fine message")
    bob.send(t="edit_msg", id=fine["id"], text="badword")                    # edits too
    assert "isn't allowed" in (await bob.wait_for("error"))["msg"]
    amy.send(t="admin", cmd="filter_set", words="")
    assert "admins" in (await amy.wait_for("error"))["msg"]

    # ---- rules and contact reach everyone
    boss.send(t="admin", cmd="rules_set", rules="Be nice.", contact="mods@example.com")
    cfg = await amy.wait_for("config")
    assert cfg["rules"] == "Be nice." and cfg["contact"] == "mods@example.com"
    # old reports are deleted after 90 days
    import sqlite3, time, server
    st = server.Store(DB)
    st.db.execute("UPDATE reports SET ts=?", (time.time() - 91 * 86400,))
    st.db.commit()
    assert st.prune_reports() >= 2 and st.db.execute("SELECT COUNT(*) FROM reports").fetchone()[0] == 0
    print("safety server tests passed")


if __name__ == "__main__":
    port = free_port()
    db = DB = os.path.join(tempfile.mkdtemp(), "safety.db")
    proc = run_server(port, db, "--signup", "open", "--admin", "boss")
    try:
        asyncio.run(main(port))
    finally:
        proc.kill()
