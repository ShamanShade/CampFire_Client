"""The desktop app's side of the app-store safety features: agreeing to the rules on sign-up,
Block and Report in the menus, and the moderators' Reports and Word filter windows.
Run:  QT_QPA_PLATFORM=offscreen python tests/test_safety_gui.py"""

import os
import sys

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tests"))

from test_gui import TMP, cc, free_port, login, pump, start_server  # noqa: E402
from PyQt6.QtWidgets import QApplication, QInputDialog, QMenu, QMessageBox  # noqa: E402

QMessageBox.question = staticmethod(lambda *a, **k: QMessageBox.StandardButton.Yes)
QMessageBox.information = staticmethod(lambda *a, **k: QMessageBox.StandardButton.Ok)
QInputDialog.getItem = staticmethod(lambda *a, **k: ("Harassment or bullying", True))


def texts(menu):
    return [a.text() for a in menu.actions() if a.text()]


def main():
    app = QApplication(sys.argv)
    port = free_port()
    db = os.path.join(TMP, "safety_gui.db")
    if os.path.exists(db):
        os.remove(db)
    server = start_server(port, db)                  # alice is admin
    try:
        # a new account: the rules show up, and you have to tick I agree
        cc.SERVER_HOST, cc.SERVER_PORT = "127.0.0.1", port
        w = cc.LoginWindow()
        w.user_input.setText("newbie")
        w.pass_input.setText("secret")
        w.show()
        w.login()
        pump(lambda: w.rules_view.isVisible())
        assert "zero tolerance" in w.rules_view.toPlainText() and w.agree.isVisible()
        w.login()                                    # not ticked: nothing happens
        assert "Tick" in w.status.text()
        w.agree.setChecked(True)
        w.login()
        pump(lambda: w.chat is not None)
        w.chat.leave("done")

        a = login(port, "alice").chat
        b = login(port, "bob").chat
        c = login(port, "carl").chat
        for x in (a, b, c):
            x.open_conv("#general")
        pump(lambda: {"alice", "bob", "carl"} <= set(c.users))

        # bob is mean; carl blocks him from the message's menu
        b.input.setText("you're awful"); b.send_input()
        pump(lambda: any(m.get("text") == "you're awful" for m in c.convs["#general"]))
        mean = next(m for m in c.convs["#general"] if m.get("text") == "you're awful")
        menu = QMenu()
        c.add_message_actions(menu, mean)
        assert {"Report message...", "Block bob"} <= set(texts(menu)), texts(menu)
        own = QMenu()
        b.add_message_actions(own, next(m for m in b.convs["#general"] if m.get("text") == "you're awful"))
        assert "Report message..." not in texts(own)
        # report it
        c.report(message=mean)
        pump(lambda: a.report_count == 1)
        assert "Reports (1)..." in [x.text() for x in a.admin_menu.actions()]
        # block him
        c.block("bob", True)
        pump(lambda: c.blocked == {"bob"})
        assert not any(m.get("user") == "bob" for m in c.convs["#general"])
        b.input.setText("still here"); b.send_input()
        pump(lambda: any(m.get("text") == "still here" for m in a.convs["#general"]))
        assert not any(m.get("text") == "still here" for m in c.convs["#general"])
        # the person menu now offers Unblock
        cc.QMenu.exec = lambda self, *x: setattr(cc, "last_menu", self)
        item = next(c.user_list.item(i) for i in range(c.user_list.count())
                    if c.user_list.item(i).data(cc.Qt.ItemDataRole.UserRole) == "bob")
        c.person_menu(c.user_list, c.user_list.visualItemRect(item).center())
        assert "Unblock" in texts(cc.last_menu) and "Report..." in texts(cc.last_menu)

        # the moderator deletes the reported message from Admin > Reports
        a.open_reports()
        dlg = a.reports_dlg
        pump(lambda: dlg.reports)
        assert "you're awful" in dlg.list.item(0).text() and "carl" in dlg.list.item(0).text()
        dlg.list.setCurrentRow(0)
        assert dlg.delete_btn.isEnabled()
        dlg.close_report("delete")
        pump(lambda: not dlg.reports and a.report_count == 0)
        pump(lambda: not any(m.get("text") == "you're awful" for m in b.convs["#general"]))

        # word filter window
        a.open_filter()
        f = a.filter_dlg
        f.words.setPlainText("darn")
        f.mode.setCurrentIndex(f.mode.findData("mask"))
        a.admin("filter_set", words=f.words.toPlainText(), mode="mask")
        pump(lambda: f.words.toPlainText() == "darn")
        b.input.setText("oh darn it"); b.send_input()
        pump(lambda: any(m.get("text") == "oh d*** it" for m in a.convs["#general"]))

        # rules and contact reach everyone
        a.admin("rules_set", rules="Be kind.", contact="mods@example.com")
        pump(lambda: c.contact == "mods@example.com" and c.rules_text == "Be kind.")
        # Settings has Blocked people...
        dlg = cc.SettingsDialog(c)
        from PyQt6.QtWidgets import QPushButton
        assert "Blocked people..." in [x.text() for x in dlg.findChildren(QPushButton)]
        QInputDialog.getItem = staticmethod(lambda *x, **k: ("bob", True))
        dlg.manage_blocked()
        pump(lambda: c.blocked == set())
        dlg.reject()
        print("safety gui tests passed")
    finally:
        server.terminate()


if __name__ == "__main__":
    main()
