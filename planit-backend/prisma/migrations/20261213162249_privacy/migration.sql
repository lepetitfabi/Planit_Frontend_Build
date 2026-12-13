-- AlterTable
ALTER TABLE `chat_read_states` ADD COLUMN `email_consent_at` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `users` ADD COLUMN `privacy_notice_at` DATETIME(3) NULL,
    ADD COLUMN `privacy_notice_version` VARCHAR(20) NULL;
