# VayuMitra edge simulator (stands in for the Raspberry Pi in Round 2).
# Build context is the repo root (it needs edge/ and scenarios/).
FROM python:3.14.6-slim

WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1

COPY edge/requirements.txt edge/requirements.txt
RUN pip install --no-cache-dir -r edge/requirements.txt

COPY edge/ edge/
COPY scenarios/ scenarios/
COPY buildings/ buildings/

# Run as a normal user, not root
RUN useradd --create-home --uid 1000 vayu
USER vayu

# ROOM_ID, ROOM_NAME, BUILDING, SCENARIO and SPEED come from docker-compose / .env
CMD ["python", "-m", "edge.run", "--loop"]
