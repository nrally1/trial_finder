FROM python:3.12-slim
WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app
COPY data ./data
ENV PYTHONPATH=/srv/app PORT=8000
# --no-access-log: request paths only would be logged anyway, but we keep logs minimal on purpose
CMD ["sh", "-c", "uvicorn trialfinder.api:app --host 0.0.0.0 --port ${PORT} --no-access-log"]
