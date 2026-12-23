-- =========================================================================
-- URxpenz Migration: Persist Referral Codes, Counts & Discounts in users table
-- Run this in your Supabase Dashboard -> SQL Editor -> New Query -> Run
-- =========================================================================

ALTER TABLE users ADD COLUMN IF NOT EXISTS "referralCode" TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS "referralCount" INTEGER DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS "friendsReferred" JSONB DEFAULT '[]'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS "referredBy" TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS "hasReferralBonus" BOOLEAN DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS "lastDiscountUsed" INTEGER DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS "lastDiscountUsedAt" TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_users_referral_code ON users("referralCode");
