-- Release approvals are consumed once. Keep the receipt even if the account is
-- subsequently removed or its grant revoked. Legacy databases have no person ID.
CREATE TABLE IF NOT EXISTS orientation.manager_promotions (
  promotion_id uuid PRIMARY KEY,
  email text NOT NULL,
  person_id uuid,
  applied_at timestamptz NOT NULL DEFAULT now()
);
