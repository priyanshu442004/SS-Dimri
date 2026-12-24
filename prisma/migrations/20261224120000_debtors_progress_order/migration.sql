-- AlterTable
ALTER TABLE "client_dues" ADD COLUMN     "invoice_date" DATE,
ADD COLUMN     "invoice_file_id" UUID,
ADD COLUMN     "received_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "tds_amount" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "attendance_policies" ADD COLUMN     "plan_check_at" VARCHAR(5) NOT NULL DEFAULT '10:00',
ADD COLUMN     "progress_check_at" VARCHAR(5) NOT NULL DEFAULT '14:00';

-- AlterTable
ALTER TABLE "daily_plans" ADD COLUMN     "plan_reminded_at" TIMESTAMPTZ(3),
ADD COLUMN     "progress_at" TIMESTAMPTZ(3),
ADD COLUMN     "progress_note" TEXT,
ADD COLUMN     "progress_reminded_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "daily_plan_items" ADD COLUMN     "debtor_id" UUID,
ADD COLUMN     "sequence" INTEGER;

-- CreateTable
CREATE TABLE "client_due_payments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "client_due_id" UUID NOT NULL,
    "paid_on" DATE NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "tds" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "mode" VARCHAR(10) NOT NULL,
    "reference" TEXT,
    "received_in" TEXT,
    "note" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_due_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "debtors" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "owner_employee_id" UUID,
    "next_follow_up_on" DATE,
    "promised_on" DATE,
    "promise_escalated_at" TIMESTAMPTZ(3),
    "follow_up_notified_on" DATE,
    "auto_remind" BOOLEAN NOT NULL DEFAULT true,
    "last_client_reminder_on" DATE,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "debtors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "debtor_follow_ups" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "debtor_id" UUID NOT NULL,
    "followed_on" DATE NOT NULL,
    "mode" VARCHAR(10) NOT NULL,
    "response" TEXT,
    "promised_on" DATE,
    "remark" TEXT,
    "next_follow_up_on" DATE,
    "actor_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "debtor_follow_ups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "debtor_settings" (
    "organization_id" UUID NOT NULL,
    "auto_remind" BOOLEAN NOT NULL DEFAULT false,
    "remind_every_days" INTEGER NOT NULL DEFAULT 7,
    "email_subject" TEXT,
    "email_body" TEXT,
    "whatsapp_template" TEXT,
    "whatsapp_language" VARCHAR(10) NOT NULL DEFAULT 'en',
    "accounts" TEXT[],
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "debtor_settings_pkey" PRIMARY KEY ("organization_id")
);

-- CreateIndex
CREATE INDEX "client_due_payments_client_due_id_idx" ON "client_due_payments"("client_due_id");

-- CreateIndex
CREATE INDEX "client_due_payments_organization_id_paid_on_idx" ON "client_due_payments"("organization_id", "paid_on");

-- CreateIndex
CREATE UNIQUE INDEX "debtors_client_id_key" ON "debtors"("client_id");

-- CreateIndex
CREATE INDEX "debtors_organization_id_next_follow_up_on_idx" ON "debtors"("organization_id", "next_follow_up_on");

-- CreateIndex
CREATE INDEX "debtors_owner_employee_id_idx" ON "debtors"("owner_employee_id");

-- CreateIndex
CREATE INDEX "debtor_follow_ups_debtor_id_followed_on_idx" ON "debtor_follow_ups"("debtor_id", "followed_on");

-- CreateIndex
CREATE UNIQUE INDEX "client_dues_invoice_file_id_key" ON "client_dues"("invoice_file_id");

-- CreateIndex
CREATE INDEX "daily_plan_items_debtor_id_idx" ON "daily_plan_items"("debtor_id");

-- AddForeignKey
ALTER TABLE "client_dues" ADD CONSTRAINT "client_dues_invoice_file_id_fkey" FOREIGN KEY ("invoice_file_id") REFERENCES "stored_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_due_payments" ADD CONSTRAINT "client_due_payments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_due_payments" ADD CONSTRAINT "client_due_payments_client_due_id_fkey" FOREIGN KEY ("client_due_id") REFERENCES "client_dues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_due_payments" ADD CONSTRAINT "client_due_payments_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debtors" ADD CONSTRAINT "debtors_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debtors" ADD CONSTRAINT "debtors_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debtors" ADD CONSTRAINT "debtors_owner_employee_id_fkey" FOREIGN KEY ("owner_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debtor_follow_ups" ADD CONSTRAINT "debtor_follow_ups_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debtor_follow_ups" ADD CONSTRAINT "debtor_follow_ups_debtor_id_fkey" FOREIGN KEY ("debtor_id") REFERENCES "debtors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debtor_follow_ups" ADD CONSTRAINT "debtor_follow_ups_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debtor_settings" ADD CONSTRAINT "debtor_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debtor_settings" ADD CONSTRAINT "debtor_settings_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_plan_items" ADD CONSTRAINT "daily_plan_items_debtor_id_fkey" FOREIGN KEY ("debtor_id") REFERENCES "debtors"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- The SSDA firm's own accounts (its Audit_Invoices_Payment_Tracker names these two); editable on the Debtors page.
INSERT INTO "debtor_settings" ("organization_id", "accounts", "updated_at")
SELECT "id", ARRAY['SSDA account', 'Rawat ji account', 'Cash', 'Other'], now() FROM "organizations" WHERE "id" = '01a188d8-c7ff-700f-a46f-1aa179bacdda';
