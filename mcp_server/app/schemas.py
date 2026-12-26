from typing import Optional
from pydantic import BaseModel, Field, field_validator

class SearchRestaurantsArgs(BaseModel):
    query: str = ""
    veg_only: bool = False
    max_price: Optional[float] = Field(default=None, ge=0)
    min_rating: Optional[float] = Field(default=None, ge=0, le=5)
    limit: int = Field(default=5, ge=1, le=20)

class EmptyArgs(BaseModel):
    pass

class ManageCartArgs(BaseModel):
    action: str
    dish_id: Optional[int] = Field(default=None, ge=1)
    quantity: int = Field(default=1, ge=1, le=50)

    @field_validator("action")
    @classmethod
    def check_action(cls, v):
        if v not in {"add", "update", "remove", "clear"}:
            raise ValueError("action must be add, update, remove, or clear")
        return v

    @field_validator("dish_id")
    @classmethod
    def dish_required(cls, v, info):
        return v

class PlaceOrderArgs(BaseModel):
    restaurant_id: int = Field(ge=1)
    address_id: int = Field(ge=1)
    payment_method: str = "COD"
    idempotency_key: Optional[str] = None
    confirmation_token: Optional[str] = None

    @field_validator("payment_method")
    @classmethod
    def check_pm(cls, v):
        v = v.upper()
        if v not in {"COD", "UPI", "CARD"}:
            raise ValueError("payment_method must be COD, UPI, or CARD")
        return v

class TrackOrderArgs(BaseModel):
    order_id: int = Field(ge=1)