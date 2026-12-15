/*
  # Beyond The Boardroom registrations + automatic WhatsApp alert

  1. Table `btb_registrations`: one row per registration from /btb-registration.
     Anonymous visitors may only INSERT; nobody can read rows with the public key.
  2. Trigger: after each insert, the database itself calls CallMeBot (via pg_net)
     and sends the details as a table to the organiser's WhatsApp.

  Run once in Supabase → SQL Editor. Replace YOUR_CALLMEBOT_APIKEY first.
*/

-- 1. Table ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS btb_registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  mobile text NOT NULL,
  email text NOT NULL,
  company text NOT NULL,
  industry text NOT NULL,
  interested text NOT NULL,
  acknowledgement text,
  goals text[] NOT NULL DEFAULT '{}',
  goal_other text,
  years_operating text NOT NULL,
  payment_amount integer,
  payment_status text NOT NULL DEFAULT 'pending_verification',
  whatsapp_request_id bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE btb_registrations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can register for Beyond The Boardroom" ON btb_registrations;
CREATE POLICY "Anyone can register for Beyond The Boardroom"
  ON btb_registrations FOR INSERT TO anon, authenticated WITH CHECK (true);

-- 2. Automatic WhatsApp alert -------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE OR REPLACE FUNCTION notify_btb_whatsapp() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  callmebot_apikey constant text := 'YOUR_CALLMEBOT_APIKEY';
  whatsapp_phone   constant text := '919121315444';
  nl constant text := chr(10);
  goals text;
  msg text;
BEGIN
  SELECT string_agg(CASE WHEN g = 'Other' THEN 'Other: ' || coalesce(NEW.goal_other, '') ELSE g END, ', ')
    INTO goals FROM unnest(NEW.goals) AS g;

  msg := '*Beyond The Boardroom - New Registration*' || nl ||
         'Network In Action | Guntur' || nl || nl || '```' || nl ||
         'Name       | ' || NEW.name || nl ||
         'Mobile     | ' || NEW.mobile || nl ||
         'Email      | ' || NEW.email || nl ||
         'Company    | ' || NEW.company || nl ||
         'Industry   | ' || NEW.industry || nl ||
         'Interested | ' || NEW.interested || nl ||
         'Fee agreed | ' || CASE WHEN NEW.acknowledgement LIKE 'I Understand%' THEN 'Yes' ELSE 'No' END || nl ||
         'Goal       | ' || coalesce(goals, '-') || nl ||
         'Experience | ' || NEW.years_operating || nl ||
         'Amount     | ' || CASE WHEN NEW.payment_amount IS NOT NULL THEN '₹' || NEW.payment_amount || ' (UPI QR)' ELSE '-' END || nl ||
         'Payment    | ' || CASE WHEN NEW.payment_amount IS NOT NULL THEN 'Paid (confirmed by client)' ELSE 'Not attending' END || nl ||
         'Submitted  | ' || to_char(NEW.created_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH12:MI AM') || nl ||
         '```';

  NEW.whatsapp_request_id := net.http_get(
    url := 'https://api.callmebot.com/whatsapp.php',
    params := jsonb_build_object('phone', whatsapp_phone, 'apikey', callmebot_apikey, 'text', msg),
    timeout_milliseconds := 20000
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS btb_whatsapp_alert ON btb_registrations;
CREATE TRIGGER btb_whatsapp_alert
  BEFORE INSERT ON btb_registrations
  FOR EACH ROW EXECUTE FUNCTION notify_btb_whatsapp();
