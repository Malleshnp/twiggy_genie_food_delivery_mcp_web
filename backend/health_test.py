from fastapi import FastAPI

app = FastAPI(title="FoodHub API Test")

@app.get("/")
def home():
    return {"message": "FoodHub API is running"}

@app.get("/api/health")
def health():
    return {
        "status": "healthy",
        "backend": "FastAPI",
        "database": "Not connected yet"
    }