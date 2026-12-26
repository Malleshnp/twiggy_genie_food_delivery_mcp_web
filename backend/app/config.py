import os
from dotenv import load_dotenv

from decimal import Decimal

load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL", "")




APP_ENV = os.getenv("APP_ENV", "development").lower()

JWT_SECRET = os.getenv("JWT_SECRET", "")
JWT_ALGORITHM = os.getenv("JWT_ALGORITHM", "HS256")
ACCESS_TOKEN_MINUTES = int(os.getenv("ACCESS_TOKEN_MINUTES", "10080"))

if APP_ENV == "production":
    if not JWT_SECRET or JWT_SECRET == "development-only-change-this-secret":
        raise RuntimeError("A secure JWT_SECRET is required in production.")


JWT_ALGORITHM = os.getenv("JWT_ALGORITHM", "HS256")
ACCESS_TOKEN_MINUTES = int(os.getenv("ACCESS_TOKEN_MINUTES", "10080"))
FRONTEND_ORIGINS = [
    item.strip()
    for item in os.getenv(
        "FRONTEND_ORIGINS",
        "http://127.0.0.1:8000,http://localhost:8000,http://127.0.0.1:5500,http://localhost:5500,http://127.0.0.1:3000,http://localhost:3000,http://127.0.0.1:5173,http://localhost:5173"
    ).split(",")
    if item.strip()
]


GST_PERCENT = Decimal(os.getenv("GST_PERCENT", "5"))
DELIVERY_FEE = Decimal(os.getenv("DELIVERY_FEE", "30"))
PLATFORM_FEE = Decimal(os.getenv("PLATFORM_FEE", "5"))
FREE_DELIVERY_ABOVE = Decimal(os.getenv("FREE_DELIVERY_ABOVE", "499"))