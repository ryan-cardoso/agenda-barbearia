-- Multi-barbeiro: profissionais, expediente por profissional, código de reserva
-- e novos status do atendimento (completed / no_show).
CREATE TABLE barbers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO barbers(id,name,active,created_at) VALUES (1,'Barbeiro principal',1,0);

CREATE TABLE services_new (
  id INTEGER PRIMARY KEY,
  barber_id INTEGER NOT NULL DEFAULT 1 REFERENCES barbers(id),
  name TEXT NOT NULL,
  minutes INTEGER NOT NULL CHECK (minutes BETWEEN 15 AND 180 AND minutes % 15 = 0),
  cents INTEGER NOT NULL CHECK (cents BETWEEN 0 AND 9999999),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
);
INSERT INTO services_new(id,barber_id,name,minutes,cents,active)
  SELECT id,1,name,minutes,cents,active FROM services;

CREATE TABLE hours_new (
  barber_id INTEGER NOT NULL DEFAULT 1 REFERENCES barbers(id),
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  opened INTEGER NOT NULL CHECK (opened IN (0,1)),
  start_min INTEGER NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  end_min INTEGER NOT NULL CHECK (end_min BETWEEN 1 AND 1440),
  break_start INTEGER,
  break_end INTEGER,
  PRIMARY KEY (barber_id, weekday),
  CHECK (start_min < end_min),
  CHECK ((break_start IS NULL AND break_end IS NULL) OR
         (break_start IS NOT NULL AND break_end IS NOT NULL AND start_min <= break_start AND break_start < break_end AND break_end <= end_min))
);
INSERT INTO hours_new(barber_id,weekday,opened,start_min,end_min,break_start,break_end)
  SELECT 1,weekday,opened,start_min,end_min,break_start,break_end FROM hours;

CREATE TABLE bookings_new (
  id TEXT PRIMARY KEY,
  barber_id INTEGER NOT NULL DEFAULT 1 REFERENCES barbers(id),
  code TEXT NOT NULL UNIQUE DEFAULT ('BRB-' || upper(hex(randomblob(2))) || '-' || upper(hex(randomblob(2)))),
  day TEXT NOT NULL,
  start_min INTEGER NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  end_min INTEGER NOT NULL CHECK (end_min <= 1440 AND end_min > start_min),
  kind TEXT NOT NULL CHECK (kind IN ('booking','block')),
  service_id INTEGER REFERENCES services_new(id),
  service_name TEXT NOT NULL,
  customer TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  payment TEXT NOT NULL CHECK (payment IN ('pix','cash','card','pending','none')),
  cents INTEGER NOT NULL CHECK (cents BETWEEN 0 AND 9999999),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled','completed','no_show')),
  received INTEGER NOT NULL DEFAULT 0 CHECK (received IN (0,1)),
  created_at INTEGER NOT NULL,
  reminder_channel TEXT NOT NULL DEFAULT 'none' CHECK (reminder_channel IN ('none','email','whatsapp')),
  reminder_email TEXT,
  reminder_at INTEGER,
  reminder_state TEXT NOT NULL DEFAULT 'none' CHECK (reminder_state IN ('none','pending','sending','sent','failed','skipped','cancelled')),
  reminder_version INTEGER NOT NULL DEFAULT 0,
  reminder_claimed_at INTEGER,
  reminder_sent_at INTEGER,
  reminder_consent_at INTEGER,
  CHECK ((kind = 'booking' AND service_id IS NOT NULL AND payment != 'none') OR
         (kind = 'block' AND service_id IS NULL AND payment = 'none'))
);
INSERT INTO bookings_new(id,barber_id,code,day,start_min,end_min,kind,service_id,service_name,customer,phone,payment,cents,status,received,created_at,
  reminder_channel,reminder_email,reminder_at,reminder_state,reminder_version,reminder_claimed_at,reminder_sent_at,reminder_consent_at)
  SELECT id,1,
    'BRB-' ||
    substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',(random() & 31)+1,1) ||
    substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',(random() & 31)+1,1) ||
    substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',(random() & 31)+1,1) ||
    substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',(random() & 31)+1,1) || '-' ||
    substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',(random() & 31)+1,1) ||
    substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',(random() & 31)+1,1) ||
    substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',(random() & 31)+1,1) ||
    substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',(random() & 31)+1,1),
    day,start_min,end_min,kind,service_id,service_name,customer,phone,payment,cents,status,received,created_at,
    reminder_channel,reminder_email,reminder_at,reminder_state,reminder_version,reminder_claimed_at,reminder_sent_at,reminder_consent_at
  FROM bookings;

DROP TABLE bookings;
DROP TABLE hours;
DROP TABLE services;
ALTER TABLE services_new RENAME TO services;
ALTER TABLE hours_new RENAME TO hours;
ALTER TABLE bookings_new RENAME TO bookings;

CREATE INDEX services_barber ON services(barber_id, active);
CREATE INDEX bookings_calendar ON bookings(barber_id, day, start_min, end_min) WHERE status = 'active';
CREATE INDEX bookings_day ON bookings(day);
CREATE INDEX bookings_reminder_due ON bookings(reminder_channel, reminder_at) WHERE reminder_state = 'pending' AND status = 'active';
CREATE INDEX bookings_reminder_claimed ON bookings(reminder_claimed_at) WHERE reminder_state = 'sending';

CREATE TRIGGER booking_no_overlap_insert BEFORE INSERT ON bookings
WHEN NEW.status = 'active' AND EXISTS (
  SELECT 1 FROM bookings WHERE status = 'active' AND barber_id = NEW.barber_id AND day = NEW.day
    AND start_min < NEW.end_min AND end_min > NEW.start_min
)
BEGIN
  SELECT RAISE(ABORT, 'slot_unavailable');
END;
CREATE TRIGGER booking_no_overlap_update BEFORE UPDATE OF day,start_min,end_min,status,barber_id ON bookings
WHEN NEW.status = 'active' AND EXISTS (
  SELECT 1 FROM bookings WHERE id != NEW.id AND status = 'active' AND barber_id = NEW.barber_id AND day = NEW.day
    AND start_min < NEW.end_min AND end_min > NEW.start_min
)
BEGIN
  SELECT RAISE(ABORT, 'slot_unavailable');
END;
