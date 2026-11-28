"""A server running without its window (like on a rented Linux server, from a git clone):
an admin checks for and installs an update from the app, the server pulls and restarts itself,
and people reconnect. Also the install script's token step.
Run:  python tests/test_headless_update.py"""

import asyncio
import os
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tests"))

from test_server import C, free_port  # noqa: E402
from test_features_server import run_server  # noqa: E402

GIT = ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]


def sh(*args, cwd=None):
    subprocess.run(args, cwd=cwd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


async def main():
    tmp = tempfile.mkdtemp()
    try:
        # "GitHub": a bare repo with this code; the server runs from a clone of it
        work = os.path.join(tmp, "work")
        shutil.copytree(ROOT, work, ignore=shutil.ignore_patterns(".git", "__pycache__", "tests", "build", "dist"))
        sh("git", "init", "-q", "-b", "main", cwd=work)
        sh(*GIT, "add", "-A", cwd=work)
        sh(*GIT, "commit", "-qm", "one", cwd=work)
        origin = os.path.join(tmp, "origin.git")
        sh("git", "clone", "-q", "--bare", work, origin)
        app = os.path.join(tmp, "app")
        sh("git", "clone", "-q", origin, app)

        port = free_port()
        db = os.path.join(tmp, "data", "campfire.db")
        os.makedirs(os.path.dirname(db))
        proc = subprocess.Popen([sys.executable, os.path.join(app, "server.py"), "--nogui", "--host", "127.0.0.1",
                                 "--port", str(port), "--db", db, "--files", db + "_files", "--signup", "open",
                                 "--duckdns-local", "none", "--admin", "boss"],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        for _ in range(60):
            try:
                import socket
                socket.create_connection(("127.0.0.1", port), 0.2).close()
                break
            except OSError:
                time.sleep(0.1)
        try:
            boss = await C(port).open()
            ok = await boss.login("boss")
            assert "server_update" in ok["features"]
            pleb = await C(port).open()
            await pleb.login("pleb")
            # not for non-admins
            pleb.send(t="admin", cmd="server_update", action="check")
            assert "admins" in (await pleb.wait_for("error"))["msg"]
            # nothing new yet
            boss.send(t="admin", cmd="server_update", action="check")
            m = await boss.wait_for("server_update")
            assert m["mode"] == "git" and not m["available"] and m["can_install"], m
            assert m["current"].startswith("From source")
            # a new commit lands on "GitHub"
            with open(os.path.join(work, "NEW_FILE.txt"), "w") as f:
                f.write("hi")
            sh(*GIT, "add", "-A", cwd=work)
            sh(*GIT, "commit", "-qm", "two", cwd=work)
            sh("git", "push", "-q", origin, "main", cwd=work)
            boss.send(t="admin", cmd="server_update", action="check")
            m = await boss.wait_for("server_update")
            assert m["available"] and "1 new change" in m["detail"], m
            boss.send(t="admin", cmd="server_update", action="install")
            assert "restarting" in (await boss.wait_for("notice"))["msg"]
            # the same process restarts with the new code; logging in works again
            pid = proc.pid
            for _ in range(100):
                await asyncio.sleep(0.2)
                try:
                    again = await C(port).open()
                    ok = await again.login("boss")
                    break
                except Exception:
                    continue
            else:
                raise AssertionError("server didn't come back")
            assert ok["admin"] and proc.poll() is None and proc.pid == pid
            assert os.path.exists(os.path.join(app, "NEW_FILE.txt"))
        except BaseException:
            proc.kill()
            print(proc.stdout.read()[-3000:])
            raise
        finally:
            proc.kill()
            out = proc.stdout.read()
        assert "updated the server" in out, out[-2000:]

        # the install script's token step writes it into the database
        db2 = os.path.join(tmp, "two.db")
        subprocess.run([sys.executable, "-c", f"import sys; sys.path.insert(0, {ROOT!r}); import server; "
                        f"server.Store({db2!r}).set_setting('duck_token', sys.argv[1])", "tok123"], check=True)
        sys.path.insert(0, ROOT)
        import server
        assert server.Store(db2).setting("duck_token") == "tok123"
        # bash -n: the script at least parses
        subprocess.run(["bash", "-n", os.path.join(ROOT, "tools", "install_server.sh")], check=True)
        print("headless update tests passed")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    asyncio.run(main())
