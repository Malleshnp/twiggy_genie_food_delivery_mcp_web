import shutil
import os
from datetime import datetime

SRC = "mcp_test.db"
BACKUP_DIR = "backups"
os.makedirs(BACKUP_DIR, exist_ok=True)

stamp = datetime.utcnow().strftime("%Y%m%d_%H%M%S")
dst = os.path.join(BACKUP_DIR, f"mcp_test_{stamp}.db")
shutil.copy2(SRC, dst)
print("Backed up to", dst)

# Verify restore: copy backup to a temp file and check sqlite can open it
import sqlite3
tmp = os.path.join(BACKUP_DIR, f"_restore_test_{stamp}.db")
shutil.copy2(dst, tmp)
c = sqlite3.connect(tmp)
n = c.execute("select count(*) from users").fetchone()[0]
c.close()
os.remove(tmp)
print("Restore test OK, users in backup:", n)