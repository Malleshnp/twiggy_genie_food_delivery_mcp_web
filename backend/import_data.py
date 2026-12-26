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
    data = json.loads(p.read_text(encoding="utf-8"))
    if isinstance(data, dict):
        for k in ("data","items","restaurants","dishes","intents"):
            if k in data: return data[k]
    return data

def pick(d, *keys, default=None):
    for k in keys:
        for kk in d:
            if kk.lower() == k.lower():
                return d[kk]
    return default

def to_bool(v, default=True):
    if v is None: return default
    s = str(v).strip().lower()
    if s in ("true","1","yes","y","t","veg",""): return True
    if s in ("false","0","no","n","f","nonveg","non-veg","non veg"): return False
    return default

def to_float(v, default=0.0):
    try: return float(str(v).replace("₹","").replace(",","").strip())
    except: return default

# ---- 1) Ensure schema ----
with db.bind.begin() as conn:
    conn.execute(text("ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS open_time VARCHAR(5) DEFAULT '09:00'"))
    conn.execute(text("ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS close_time VARCHAR(5) DEFAULT '23:00'"))
    conn.execute(text("CREATE TABLE IF NOT EXISTS intents (id SERIAL PRIMARY KEY, tag VARCHAR(100), patterns JSONB, responses JSONB)"))
print("Schema ready.")

# ---- 2) Restaurants ----
rows = read_csv("restaurants.csv") or read_json("restaurants.json")
ins = 0
for r in rows:
    name = pick(r, "name", "restaurant_name", "Restaurant Name")
    if not name: continue
    exists = db.execute(text("SELECT id FROM restaurants WHERE name=:n"), {"n": name}).first()
    if exists: continue
    db.execute(text("""INSERT INTO restaurants (name, description, cuisine, address, image_url, is_open, open_time, close_time)
        VALUES (:name,:desc,:cuisine,:addr,:img,true,:ot,:ct)"""), {
        "name": name, "desc": pick(r,"description","desc"),
        "cuisine": pick(r,"cuisine","category"),
        "addr": pick(r,"address","location"),
        "img": pick(r,"image_url","image","img"),
        "ot": pick(r,"open_time","opening_time", default="09:00") or "09:00",
        "ct": pick(r,"close_time","closing_time", default="23:00") or "23:00",
    })
    ins += 1
db.commit()
print("restaurants inserted:", ins)

# ---- 3) Dishes ----
dishes = read_csv("dishes.csv") or read_json("dishes.json")
rest_by_lower = {}
for name, rid in db.execute(text("SELECT name, id FROM restaurants")).all():
    if name: rest_by_lower[str(name).strip().lower()] = rid

ins = 0; skipped = 0
for d in dishes:
    name = pick(d,"name","dish_name","Dish Name","item_name")
    if not name: continue
    ref = pick(d,"restaurant_name","restaurant","Restaurant","restaurant_id","rest_id")
    rid = None
    if ref is not None:
        s = str(ref).strip()
        rid = rest_by_lower.get(s.lower())
        if rid is None and s.isdigit(): rid = int(s)
        if rid is None and s.upper().startswith("R") and s[1:].isdigit():
            cand = int(s[1:])
            if cand in rest_by_lower.values(): rid = cand
    if rid is None: skipped += 1; continue
    db.execute(text("""INSERT INTO menu_items (restaurant_id,name,description,price,image_url,is_veg,is_available)
        VALUES (:rid,:name,:desc,:price,:img,:veg,:avail)"""), {
        "rid": int(rid), "name": name,
        "desc": pick(d,"description","desc"),
        "price": to_float(pick(d,"price","cost","amount"),0),
        "img": pick(d,"image_url","image","img"),
        "veg": to_bool(pick(d,"is_veg","veg","vegetarian"), True),
        "avail": to_bool(pick(d,"is_available","available"), True),
    })
    ins += 1
db.commit()
print("menu_items inserted:", ins, "skipped:", skipped)

# ---- 4) Intents ----
ints = read_json("intents.json")
ins = 0
for it in ints:
    db.execute(text("INSERT INTO intents (tag, patterns, responses) VALUES (:t,:p,:r)"), {
        "t": pick(it,"tag","intent","name"),
        "p": json.dumps(it.get("patterns") or it.get("examples") or []),
        "r": json.dumps(it.get("responses") or it.get("response") or it.get("answers") or []),
    })
    ins += 1
db.commit()
print("intents inserted:", ins)
db.close()
print("Done.")
