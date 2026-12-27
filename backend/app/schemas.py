from pydantic import BaseModel, EmailStr, Field, ConfigDict
from typing import Optional, Literal


class SignupIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    email: EmailStr
    phone: Optional[str] = None
    password: str = Field(min_length=8, max_length=128)
    role: Literal["customer", "restaurant_owner", "delivery_partner"] = "customer"
    restaurant_name: Optional[str] = Field(default=None, min_length=2, max_length=160)


class LoginIn(BaseModel):
    email: EmailStr
    password: str

class RestaurantIn(BaseModel):
    name: str
    description: Optional[str] = None
    cuisine: Optional[str] = None
    address: Optional[str] = None
    image_url: Optional[str] = None
    is_open: bool = True

class MenuItemIn(BaseModel):
    name: str
    description: Optional[str] = None
    price: float = Field(gt=0)
    image_url: Optional[str] = None
    is_veg: bool = True
    is_available: bool = True

class OrderLineIn(BaseModel):
    menu_item_id: int
    quantity: int = Field(gt=0, le=50)

class OrderCreateIn(BaseModel):
    restaurant_id: int
    items: list[OrderLineIn] = Field(min_length=1)
    delivery_address: str = Field(min_length=5)
    payment_method: str = "cod"
    idempotency_key: str | None = Field(
        default=None,
        min_length=16,
        max_length=128
    )

    delivery_latitude: Optional[float] = Field(
        default=None,
        ge=-90,
        le=90
    )
    delivery_longitude: Optional[float] = Field(
        default=None,
        ge=-180,
        le=180
    )

class AssignRiderIn(BaseModel):
    delivery_partner_id: int

class LocationIn(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)

class StatusIn(BaseModel):
    status: str

class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    name: str
    email: EmailStr
    phone: Optional[str]
    role: str
