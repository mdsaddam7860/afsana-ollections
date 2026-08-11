-- Run this AFTER `prisma migrate deploy`. Prisma cannot model tsvector
-- generated columns or trigram/GIN indexes directly, so they're applied here.

-- Extensions (also declared in schema.prisma datasource, kept here for
-- environments where migrate deploy runs before extensions are available)
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Add generated tsvector column to products
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS search_vector tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'B') ||
    setweight(to_tsvector('english', array_to_string(tags, ' ')), 'C')
  ) STORED;

-- 2. GIN index on the tsvector column for full-text search
CREATE INDEX IF NOT EXISTS idx_products_search_vector
  ON products USING GIN (search_vector);

-- 3. GIN index on tags array
CREATE INDEX IF NOT EXISTS idx_products_tags
  ON products USING GIN (tags);

-- 4. GIN index on variant attributes JSONB
CREATE INDEX IF NOT EXISTS idx_variants_attributes
  ON product_variants USING GIN (attributes);

-- 5. Trigram index for fuzzy/typo-tolerant name search
CREATE INDEX IF NOT EXISTS idx_products_name_trgm
  ON products USING GIN (name gin_trgm_ops);

-- 6. Partial index to speed up "active, not deleted" product listing (hot path)
CREATE INDEX IF NOT EXISTS idx_products_active_not_deleted
  ON products (created_at DESC)
  WHERE status = 'ACTIVE' AND deleted_at IS NULL;
