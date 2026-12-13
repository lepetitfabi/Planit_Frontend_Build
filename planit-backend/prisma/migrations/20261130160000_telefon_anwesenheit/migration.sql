-- AlterTable
ALTER TABLE `users` ADD COLUMN `phone` VARCHAR(30) NULL;

-- AlterTable
ALTER TABLE `shift_slots` ADD COLUMN `attendance` ENUM('present', 'absent') NULL,
    ADD COLUMN `attendance_note` VARCHAR(300) NULL;
