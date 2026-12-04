CREATE TABLE shop (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  whatsapp TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT ''
);
CREATE TABLE services (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  minutes INTEGER NOT NULL CHECK (minutes BETWEEN 15 AND 180 AND minutes % 15 = 0),
  cents INTEGER NOT NULL CHECK (cents BETWEEN 0 AND 9999999),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
);
CREATE TABLE hours (
  weekday INTEGER PRIMARY KEY CHECK (weekday BETWEEN 0 AND 6),
  opened INTEGER NOT NULL CHECK (opened IN (0,1)),
  start_min INTEGER NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  end_min INTEGER NOT NULL CHECK (end_min BETWEEN 1 AND 1440),
  break_start INTEGER,
  break_end INTEGER,
  CHECK (start_min < end_min),
  CHECK ((break_start IS NULL AND break_end IS NULL) OR
         (break_start IS NOT NULL AND break_end IS NOT NULL AND start_min <= break_start AND break_start < break_end AND break_end <= end_min))
);
CREATE TABLE bookings (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  start_min INTEGER NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  end_min INTEGER NOT NULL CHECK (end_min <= 1440 AND end_min > start_min),
  kind TEXT NOT NULL CHECK (kind IN ('booking','block')),
  service_id INTEGER REFERENCES services(id),
  service_name TEXT NOT NULL,
  customer TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  payment TEXT NOT NULL CHECK (payment IN ('pix','cash','card','pending','none')),
  cents INTEGER NOT NULL CHECK (cents BETWEEN 0 AND 9999999),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
  received INTEGER NOT NULL DEFAULT 0 CHECK (received IN (0,1)),
  created_at INTEGER NOT NULL,
  CHECK ((kind = 'booking' AND service_id IS NOT NULL AND payment != 'none') OR
         (kind = 'block' AND service_id IS NULL AND payment = 'none'))
);
CREATE INDEX bookings_calendar ON bookings(day,start_min,end_min) WHERE status = 'active';
CREATE INDEX bookings_day ON bookings(day);
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  hits INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TRIGGER booking_no_overlap_insert BEFORE INSERT ON bookings
WHEN NEW.status = 'active' AND EXISTS (
  SELECT 1 FROM bookings WHERE status = 'active' AND day = NEW.day
    AND start_min < NEW.end_min AND end_min > NEW.start_min
)
BEGIN
  SELECT RAISE(ABORT, 'slot_unavailable');
END;
CREATE TRIGGER booking_no_overlap_update BEFORE UPDATE OF day,start_min,end_min,status ON bookings
WHEN NEW.status = 'active' AND EXISTS (
  SELECT 1 FROM bookings WHERE id != NEW.id AND status = 'active' AND day = NEW.day
    AND start_min < NEW.end_min AND end_min > NEW.start_min
)
BEGIN
  SELECT RAISE(ABORT, 'slot_unavailable');
END;
INSERT INTO shop (id,name,whatsapp,address) VALUES (1,'Barbearia do Bairro','','Mucuri · BA');
INSERT INTO services (name,minutes,cents) VALUES ('Corte adulto',60,3500), ('Corte + barba',90,5500);
INSERT INTO hours VALUES
(0,0,540,1080,720,780),(1,1,540,1080,720,780),(2,1,540,1080,720,780),
(3,1,540,1080,720,780),(4,1,540,1080,720,780),(5,1,540,1080,720,780),
(6,1,540,1080,720,780);
