-- Runs automatically on first container start (docker-entrypoint-initdb.d).
-- Creates a second, separate database in the SAME Postgres instance so
-- integration tests never touch dev data, without needing a second container.
CREATE DATABASE hairco_test_db OWNER hairco;
