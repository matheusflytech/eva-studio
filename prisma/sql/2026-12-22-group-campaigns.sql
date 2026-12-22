-- Campanhas de grupos do WhatsApp, link com cliques, leitura por pessoa e
-- nome/foto do chip.
--
-- Só tabelas novas: nada existente muda e o app funciona antes e depois de
-- rodar (sem ela, a tela Campanhas mostra um aviso). O worker decide na subida
-- se as tabelas existem: REINICIE o worker depois de rodar.
--
--   group_campaigns            campanha = nome + grupos (de um ou mais chips)
--   group_campaign_groups      os grupos de cada campanha
--   group_dispatches           cada mensagem mandada ou agendada para a campanha
--   group_dispatch_broadcasts  o disparo de cada chip (eva_studio_broadcasts) daquela mensagem
--   group_link_visitors        pessoas diferentes que clicaram (hash)
--   group_message_receipts     pessoas do grupo que receberam e leram (hash)
--   channel_profiles           nome e foto do WhatsApp do chip
--
-- RLS ligado e sem política: o app fala pelo Prisma (dono das tabelas) e a API
-- pública do Supabase não lê nem escreve nada aqui.
BEGIN;

CREATE TABLE IF NOT EXISTS "eva_studio_group_campaigns" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL REFERENCES "eva_studio_organizations"("id") ON DELETE CASCADE,
    "name" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "eva_studio_group_campaigns_orgId_idx" ON "eva_studio_group_campaigns"("orgId");

CREATE TABLE IF NOT EXISTS "eva_studio_group_campaign_groups" (
    "campaignId" TEXT NOT NULL REFERENCES "eva_studio_group_campaigns"("id") ON DELETE CASCADE,
    "groupId" TEXT NOT NULL REFERENCES "eva_studio_whatsapp_groups"("id") ON DELETE CASCADE,
    PRIMARY KEY ("campaignId", "groupId")
);
CREATE INDEX IF NOT EXISTS "eva_studio_group_campaign_groups_groupId_idx" ON "eva_studio_group_campaign_groups"("groupId");

CREATE TABLE IF NOT EXISTS "eva_studio_group_dispatches" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL REFERENCES "eva_studio_organizations"("id") ON DELETE CASCADE,
    "campaignId" TEXT REFERENCES "eva_studio_group_campaigns"("id") ON DELETE SET NULL,
    "campaignName" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "mediaPath" TEXT,
    "mediaType" TEXT,
    "mediaMime" TEXT,
    "mediaName" TEXT,
    "forwarded" BOOLEAN NOT NULL DEFAULT FALSE,
    "linkLabel" TEXT,
    "linkUrl" TEXT,
    "linkCode" TEXT,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "scheduledAt" TIMESTAMP(3),
    "resendOfId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "eva_studio_group_dispatches_linkCode_key" ON "eva_studio_group_dispatches"("linkCode");
CREATE UNIQUE INDEX IF NOT EXISTS "eva_studio_group_dispatches_resendOfId_key" ON "eva_studio_group_dispatches"("resendOfId");
CREATE INDEX IF NOT EXISTS "eva_studio_group_dispatches_orgId_createdAt_idx" ON "eva_studio_group_dispatches"("orgId", "createdAt");
CREATE INDEX IF NOT EXISTS "eva_studio_group_dispatches_campaignId_idx" ON "eva_studio_group_dispatches"("campaignId");

CREATE TABLE IF NOT EXISTS "eva_studio_group_dispatch_broadcasts" (
    "broadcastId" TEXT NOT NULL PRIMARY KEY REFERENCES "eva_studio_broadcasts"("id") ON DELETE CASCADE,
    "dispatchId" TEXT NOT NULL REFERENCES "eva_studio_group_dispatches"("id") ON DELETE CASCADE,
    "channelId" TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "eva_studio_group_dispatch_broadcasts_dispatchId_idx" ON "eva_studio_group_dispatch_broadcasts"("dispatchId");

CREATE TABLE IF NOT EXISTS "eva_studio_group_link_visitors" (
    "dispatchId" TEXT NOT NULL REFERENCES "eva_studio_group_dispatches"("id") ON DELETE CASCADE,
    "visitorHash" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("dispatchId", "visitorHash")
);

CREATE TABLE IF NOT EXISTS "eva_studio_group_message_receipts" (
    "queueItemId" TEXT NOT NULL REFERENCES "eva_studio_outbound_queue"("id") ON DELETE CASCADE,
    "participantHash" TEXT NOT NULL,
    "deliveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMP(3),
    PRIMARY KEY ("queueItemId", "participantHash")
);

CREATE TABLE IF NOT EXISTS "eva_studio_channel_profiles" (
    "channelId" TEXT NOT NULL PRIMARY KEY REFERENCES "eva_studio_canais"("id") ON DELETE CASCADE,
    "name" TEXT NOT NULL DEFAULT '',
    "photo" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE "eva_studio_group_campaigns" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "eva_studio_group_campaign_groups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "eva_studio_group_dispatches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "eva_studio_group_dispatch_broadcasts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "eva_studio_group_link_visitors" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "eva_studio_group_message_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "eva_studio_channel_profiles" ENABLE ROW LEVEL SECURITY;

COMMIT;
