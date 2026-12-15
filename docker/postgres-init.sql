-- Enable trigram similarity and UUID helpers (works on stock postgres:16-alpine and home.lab shared Postgres)
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
