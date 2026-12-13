-- AlterTable
ALTER TABLE `shift_grids` ADD COLUMN `remainder` ENUM('reject', 'shortenLast', 'shortenFirst', 'ignore') NOT NULL DEFAULT 'reject';
