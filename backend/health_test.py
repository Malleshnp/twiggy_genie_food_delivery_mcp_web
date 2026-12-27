from fastapi import FastAPI

app = FastAPI(title="Twiggy Genie API Test")

@app.get("/")
def home():
    return {"message": "Twiggy Genie API is running"}

@app.get("/api/health")
def health():
    return {
        "status": "healthy",
        "backend": "FastAPI",
        "database": "Not connected yet"
    }