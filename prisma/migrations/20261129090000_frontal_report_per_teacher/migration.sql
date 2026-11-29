-- Every registered teacher files their own closing report; the admin merges them into one summary for the school.
ALTER TABLE "FrontalDay" ADD COLUMN "summaryAnswers" JSONB, ADD COLUMN "summaryEditedAt" TIMESTAMP(3), ADD COLUMN "summarySentAt" TIMESTAMP(3);
-- Days whose single report was already approved and sent keep it as their sent summary.
UPDATE "FrontalDay" d
SET "summaryAnswers" = r."answers", "summarySentAt" = r."sentToRecipientAt", "summaryEditedAt" = r."sentToRecipientAt"
FROM "FrontalDayReport" r
WHERE r."dayId" = d."id" AND r."sentToRecipientAt" IS NOT NULL;
DROP INDEX "FrontalDayReport_dayId_key";
CREATE UNIQUE INDEX "FrontalDayReport_dayId_teacherId_key" ON "FrontalDayReport"("dayId", "teacherId");
