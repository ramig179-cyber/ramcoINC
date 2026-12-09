CREATE TABLE instance_mode (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  demo boolean NOT NULL
);
INSERT INTO instance_mode (demo)
SELECT EXISTS (SELECT FROM accounts WHERE email = 'admin@delivery.example')
WHERE EXISTS (SELECT FROM accounts);
