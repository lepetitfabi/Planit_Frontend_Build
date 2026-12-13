-- Einmalig als MySQL-Admin ausführen (nur für die lokale Entwicklung):
--   mysql -u root -p < setup-db.sql
-- oder den Inhalt in MySQL Workbench / phpMyAdmin / HeidiSQL einfügen.

CREATE DATABASE IF NOT EXISTS planit CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE USER IF NOT EXISTS 'planit'@'localhost' IDENTIFIED BY 'planit';

-- Prisma legt bei `prisma migrate dev` kurzzeitig eine Shadow-Datenbank an und braucht dafür
-- das Recht, Datenbanken zu erstellen. Deshalb hier globale Rechte – nur lokal verwenden!
GRANT ALL PRIVILEGES ON *.* TO 'planit'@'localhost';
FLUSH PRIVILEGES;
