from collections import defaultdict
from fastapi import WebSocket

class ConnectionManager:
    def __init__(self):
        self.connections = defaultdict(set)

    async def connect(self, order_id: int, websocket: WebSocket):
        await websocket.accept()
        self.connections[order_id].add(websocket)

    def disconnect(self, order_id: int, websocket: WebSocket):
        self.connections[order_id].discard(websocket)

    async def broadcast(self, order_id: int, message: dict):
        stale = []
        for ws in list(self.connections[order_id]):
            try:
                await ws.send_json(message)
            except Exception:
                stale.append(ws)
        for ws in stale:
            self.disconnect(order_id, ws)

manager = ConnectionManager()
