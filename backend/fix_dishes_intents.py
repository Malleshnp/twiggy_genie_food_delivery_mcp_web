import csv, json, pathlib
from app.database import SessionLocal
from sqlalchemy import text

DATA = pathlib.Path(__file__).parent / "data"
db = SessionLocal()

def read_csv(name):
    p = DATA / name
    if not p.exists(): return []
    with p.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))

def read_json(name):
    p = DATA / name
    if not p.exists(): return []
    return json.loads(p.read_text(encoding="utf-8"))

def pick(d, *keys, default=None):
    for k in keys:
        for kk in d:
            if kk.lower() == k.lower(): return d[kk]
    return default

# Schema
with db.bind.begin() as conn:
    conn.execute(text("ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS code VARCHAR(20)"))
    conn.execute(text("CREATE TABLE IF NOT EXISTS intents (id SERIAL PRIMARY KEY, payload JSONB)"))
print("schema ok", flush=True)

# Map code → id from restaurants.csv
rest_csv = read_csv("restaurants.csv")
for r in rest_csv:
    code = pick(r, "id", "restaurant_id")
    name = pick(r, "name", "restaurant_name")
    if not code or not name: continue
    row = db.execute(text("SELECT id FROM restaurants WHERE name=:n"), {"n": name}).first()
    if row:
        db.execute(text("UPDATE restaurants SET code=:c WHERE id=:i"), {"c": code, "i": row[0]})
db.commit()
print("codes set", flush=True)

code_to_id = {}
for code, rid in db.execute(text("SELECT code, id FROM restaurants WHERE code IS NOT NULL")).all():
    if code: code_to_id[str(code).strip()] = rid
print("code map size:", len(code_to_id), flush=True)

# Dishes
dishes = read_csv("dishes.csv")
ins = 0; skipped = 0
for d in dishes:
    name = pick(d, "name")
    code = pick(d, "restaurant_id")
    rid = code_to_id.get(str(code).strip()) if code else None
    if rid is None or not name: skipped += 1; continue
    veg_type = (pick(d, "veg_type", default="veg") or "veg").strip().lower()
    is_veg = veg_type in ("veg", "true", "1", "yes")
    db.execute(text("""INSERT INTO menu_items (restaurant_id,name,description,price,image_url,is_veg,is_available)
        VALUES (:rid,:name,:desc,:price,:img,:veg,true)"""), {
        "rid": rid, "name": name,
        "desc": pick(d, "description", "desc") or None,
        "price": float(pick(d, "price", default="0") or 0),
        "img": pick(d, "image_url", "image") or None,
        "veg": is_veg,
    })
    ins += 1
    if ins % 500 == 0:
        db.commit()
        print(f"  ...{ins} dishes inserted", flush=True)
db.commit()
print("menu_items inserted:", ins, "skipped:", skipped, flush=True)

# Intents
intents = read_json("intents.json")
db.execute(text("DELETE FROM intents"))
for it in intents:
    db.execute(text("INSERT INTO intents (payload) VALUES (:p)"), {"p": json.dumps(it)})
db.commit()
print("intents inserted:", len(intents), flush=True)

db.close()
print("Done.", flush=True)
