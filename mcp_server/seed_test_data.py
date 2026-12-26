from app.database import SessionLocal, engine, Base
from app import models
from app.security import hash_password
from datetime import datetime, timezone

Base.metadata.create_all(bind=engine)
db = SessionLocal()

if not db.query(models.User).filter_by(email="alice@example.com").first():
    u = models.User(email="alice@example.com", name="Alice", password_hash=hash_password("Passw0rd!"))
    db.add(u); db.flush()
    db.add(models.SavedAddress(user_id=u.id, label="Home", address_line="221B Baker Street, Pune"))
    r1 = models.Restaurant(name="Spice Garden", rating=4.5, is_open=True)
    r2 = models.Restaurant(name="Green Bowl", rating=4.2, is_open=True)
    db.add_all([r1, r2]); db.flush()
    db.add_all([
        models.Dish(restaurant_id=r1.id, name="Veg Biryani", price=320, is_veg=True, is_available=True),
        models.Dish(restaurant_id=r1.id, name="Paneer Tikka", price=280, is_veg=True, is_available=True),
        models.Dish(restaurant_id=r2.id, name="Quinoa Salad", price=390, is_veg=True, is_available=True),
        models.Dish(restaurant_id=r2.id, name="Chicken Bowl", price=450, is_veg=False, is_available=True),
    ])
    db.commit()
    print("Seeded. User: alice@example.com / Passw0rd!")
else:
    print("Already seeded.")
db.close()