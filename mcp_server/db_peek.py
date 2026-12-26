import sqlite3

c = sqlite3.connect("mcp_test.db")
print("audit_logs count:", c.execute("select count(*) from audit_logs").fetchone()[0])
print("last 5 audit:", c.execute(
    "select tool_name, result_ok from audit_logs order by id desc limit 5"
).fetchall())
print("orders:", c.execute(
    "select id, status, payment_method, total from orders order by id desc limit 5"
).fetchall())
print("confirmation_tokens (total, used):", c.execute(
    "select count(*), coalesce(sum(used),0) from confirmation_tokens"
).fetchone())
print("rate_limit_events:", c.execute(
    "select count(*) from rate_limit_events"
).fetchone()[0])
print("revoked_tokens exists:", c.execute(
    "select name from sqlite_master where type='table' and name='revoked_tokens'"
).fetchall())
c.execute("delete from rate_limit_events")
c.commit()
print("rate_limit_events after reset:", c.execute("select count(*) from rate_limit_events").fetchone()[0])
c.close()