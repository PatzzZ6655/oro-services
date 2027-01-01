-- Install explicitly on the independently attested DATABASE_URL target.
-- No runtime invocation, customer data writes or automatic migrations.
CREATE TABLE IF NOT EXISTS public.enquiry_rate (
  ip text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS enquiry_rate_ip_at ON public.enquiry_rate (ip, at);
