-- DropForeignKey
ALTER TABLE `events` DROP FOREIGN KEY `events_created_by_fkey`;

-- DropIndex
DROP INDEX `events_created_by_fkey` ON `events`;

-- AlterTable
ALTER TABLE `events` MODIFY `created_by` INTEGER NULL;

-- AddForeignKey
ALTER TABLE `events` ADD CONSTRAINT `events_created_by_fkey` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
