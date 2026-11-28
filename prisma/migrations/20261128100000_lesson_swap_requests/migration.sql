-- A teacher asks another teacher to take over a lesson; the lesson moves only when the other teacher accepts. Additive only.
CREATE TABLE "LessonSwapRequest" (
    "id" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "fromTeacherId" TEXT NOT NULL,
    "toTeacherId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "respondedAt" TIMESTAMP(3),
    CONSTRAINT "LessonSwapRequest_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "LessonSwapRequest_toTeacherId_status_idx" ON "LessonSwapRequest"("toTeacherId", "status");
CREATE INDEX "LessonSwapRequest_fromTeacherId_status_idx" ON "LessonSwapRequest"("fromTeacherId", "status");
CREATE INDEX "LessonSwapRequest_lessonId_idx" ON "LessonSwapRequest"("lessonId");
-- One open request per lesson.
CREATE UNIQUE INDEX "LessonSwapRequest_one_pending_per_lesson" ON "LessonSwapRequest"("lessonId") WHERE "status" = 'pending';
