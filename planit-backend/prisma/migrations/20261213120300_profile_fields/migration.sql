-- AlterTable
ALTER TABLE `events` ADD COLUMN `show_email_to_members` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `users` ADD COLUMN `first_name` VARCHAR(50) NOT NULL DEFAULT '',
    ADD COLUMN `last_name` VARCHAR(50) NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE `event_profile_fields` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `event_id` INTEGER NOT NULL,
    `key` VARCHAR(40) NOT NULL,
    `label` VARCHAR(80) NOT NULL,
    `type` ENUM('text', 'select', 'multiselect', 'boolean') NOT NULL,
    `mode` ENUM('hidden', 'optional', 'required') NOT NULL DEFAULT 'hidden',
    `visibility` ENUM('admins', 'members') NOT NULL DEFAULT 'admins',
    `options` JSON NULL,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `is_standard` BOOLEAN NOT NULL DEFAULT false,
    `sensitive` BOOLEAN NOT NULL DEFAULT false,
    `consent_purpose` VARCHAR(300) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `event_profile_fields_event_id_key_key`(`event_id`, `key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `event_profile_values` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `event_id` INTEGER NOT NULL,
    `person_id` INTEGER NOT NULL,
    `field_id` INTEGER NOT NULL,
    `value` JSON NOT NULL,
    `consent_at` DATETIME(3) NULL,
    `updated_by` INTEGER NULL,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `event_profile_values_event_id_idx`(`event_id`),
    INDEX `event_profile_values_field_id_idx`(`field_id`),
    UNIQUE INDEX `event_profile_values_person_id_field_id_key`(`person_id`, `field_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `event_profile_fields` ADD CONSTRAINT `event_profile_fields_event_id_fkey` FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `event_profile_values` ADD CONSTRAINT `event_profile_values_person_id_fkey` FOREIGN KEY (`person_id`) REFERENCES `persons`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `event_profile_values` ADD CONSTRAINT `event_profile_values_field_id_fkey` FOREIGN KEY (`field_id`) REFERENCES `event_profile_fields`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Vorhandene Namen am letzten Leerzeichen in Vor- und Nachname aufteilen („Anna Maria Keller“ → „Anna Maria“ + „Keller“).
-- Ohne Leerzeichen wird der ganze Name zum Vornamen.
UPDATE `users`
SET `last_name` = IF(LOCATE(' ', TRIM(`display_name`)) > 0, LEFT(SUBSTRING_INDEX(TRIM(`display_name`), ' ', -1), 50), ''),
    `first_name` = LEFT(
      IF(LOCATE(' ', TRIM(`display_name`)) > 0,
         TRIM(LEFT(TRIM(`display_name`), CHAR_LENGTH(TRIM(`display_name`)) - CHAR_LENGTH(SUBSTRING_INDEX(TRIM(`display_name`), ' ', -1)) - 1)),
         TRIM(`display_name`)),
      50);
