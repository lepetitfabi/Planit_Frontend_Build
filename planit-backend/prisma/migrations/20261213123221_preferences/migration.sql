-- CreateTable
CREATE TABLE `person_preferences` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `event_id` INTEGER NOT NULL,
    `person_id` INTEGER NOT NULL,
    `category_ids` JSON NOT NULL,
    `target_minutes` INTEGER NULL,
    `min_minutes` INTEGER NULL,
    `max_minutes` INTEGER NULL,
    `note` VARCHAR(500) NULL,
    `admin_changed_at` DATETIME(3) NULL,
    `admin_changed_by` INTEGER NULL,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `person_preferences_person_id_key`(`person_id`),
    INDEX `person_preferences_event_id_idx`(`event_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `person_unavailabilities` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `event_id` INTEGER NOT NULL,
    `person_id` INTEGER NOT NULL,
    `start_at` DATETIME(3) NOT NULL,
    `end_at` DATETIME(3) NOT NULL,
    `reason` VARCHAR(200) NULL,
    `created_by` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `person_unavailabilities_event_id_idx`(`event_id`),
    INDEX `person_unavailabilities_person_id_idx`(`person_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `person_preferences` ADD CONSTRAINT `person_preferences_person_id_fkey` FOREIGN KEY (`person_id`) REFERENCES `persons`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `person_unavailabilities` ADD CONSTRAINT `person_unavailabilities_person_id_fkey` FOREIGN KEY (`person_id`) REFERENCES `persons`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
