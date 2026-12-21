-- View-only logins (client, 21 Dec 2026): sees what the role sees, can change nothing.
ALTER TABLE "organization_memberships" ADD COLUMN "view_only" BOOLEAN NOT NULL DEFAULT false;
