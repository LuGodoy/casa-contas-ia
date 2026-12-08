import 'dotenv/config';
import express, { Request, Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  decodeNfceQrCode,
  getSaoPauloParts,
  normalizeTextForMatch,
  onlyDigits,
  slugifyCategory,
} from './src/shared/fiscal.ts';
import { StorageMode } from './src/shared/types.ts';
import { sha256Hex, verifyFirebaseRequestUser } from './server/auth.ts';
import {
  categorizeManualItemsWithAi,
  extractReceiptFromImageOrPdf,
  generateMonthlyAiInsight,
} from './server/gemini.ts';
import {
  computeMonthlySummary,
  createDocumentedMcpServer,
  executeMcpTool,
  MCP_TOOLS_CATALOG,
  runMcpChatTurn,
  verifyPendingActionToken,
} from './server/mcpServer.ts';
import { processPastedReceiptInput, processQrOrUrlInput } from './server/nfceParser.ts';
import {
  createActiveStorageAdapter,
  FirestoreStorageAdapter,
  getOrInitAppConfig,
  GoogleDriveStorageAdapter,
} from './server/storageAdapters.ts';

const PORT = Number(process.env.PORT || 3000);

// Instantiate formal MCP Server descriptor
const _mcpServer = createDocumentedMcpServer();

async function startServer() {
  const app = express();
  app.use((_req, res, next) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    next();
  });
  app.use(express.json({ limit: '12mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, mcpTools: MCP_TOOLS_CATALOG.length });
  });

  app.get('/api/auth/session', async (req: Request, res: Response) => {
    try {
      const user = await verifyFirebaseRequestUser(req);
      const config = await getOrInitAppConfig(user);
      res.json({
        authorized: true,
        email: user.email,
        uid: user.uid,
        displayName: user.displayName,
        role: user.role,
        config,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro de autenticação';
      const status = message.includes('não está autorizado') ? 403 : 401;
      res.status(status).json({ authorized: false, error: message });
    }
  });

  app.get('/api/mcp/tools', async (req: Request, res: Response) => {
    try {
      await verifyFirebaseRequestUser(req);
      res.json({ tools: MCP_TOOLS_CATALOG });
    } catch (err) {
      res.status(401).json({ error: err instanceof Error ? err.message : 'Não autorizado' });
    }
  });

  app.post('/api/mcp/call', async (req: Request, res: Response) => {
    try {
      const user = await verifyFirebaseRequestUser(req);
      const { toolName, args } = req.body as {
        toolName?: string;
        args?: Record<string, unknown>;
      };
      if (!toolName) {
        return res.status(400).json({ error: 'toolName é obrigatório.' });
      }
      const outcome = await executeMcpTool(toolName, args || {}, user, false);
      return res.json(outcome);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro na execução MCP';
      console.error(`[API /api/mcp/call:${req.body?.toolName || 'unknown'}]`, message);
      if (message.startsWith('DRIVE_AUTH_REQUIRED')) {
        return res.status(428).json({ error: message, code: 'DRIVE_AUTH_REQUIRED' });
      }
      if (message.startsWith('CONFLICT') || message.includes('repetida')) {
        return res.status(409).json({ error: message, code: 'DUPLICATE_CONFLICT' });
      }
      return res.status(400).json({ error: message });
    }
  });

  app.post('/api/receipts/decode-qr', async (req: Request, res: Response) => {
    try {
      const user = await verifyFirebaseRequestUser(req);
      const { rawInput } = req.body as { rawInput?: string };
      if (!rawInput || !rawInput.trim()) {
        return res.status(400).json({ error: 'Informe a URL ou conteúdo do QR Code.' });
      }

      const qrDecoded = decodeNfceQrCode(rawInput);
      const { adapter } = await createActiveStorageAdapter(user);
      const [categories, aliases, existingDup] = await Promise.all([
        adapter.listCategories(),
        adapter.listAliases(),
        qrDecoded?.fiscalKey
          ? adapter.checkDuplicate(qrDecoded.fiscalKey, '')
          : Promise.resolve(null),
      ]);

      if (existingDup) {
        return res.json({
          draft: null,
          qrDecoded,
          wafBlocked: false,
          duplicateMatch: existingDup,
          message: `Nota fiscal repetida! Já foi registrada em ${existingDup.issuedAt.slice(0, 10)} (${existingDup.storeName}, R$ ${existingDup.totalAmount.toFixed(2)}) por ${existingDup.addedByEmail}.`,
        });
      }

      const outcome = await processQrOrUrlInput(
        rawInput,
        categories.map((c) => c.name),
        aliases
      );
      return res.json({ ...outcome, duplicateMatch: null });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao processar QR Code';
      console.error('[API /api/receipts/decode-qr]', message);
      if (message.startsWith('DRIVE_AUTH_REQUIRED')) {
        return res.status(428).json({ error: message, code: 'DRIVE_AUTH_REQUIRED' });
      }
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/receipts/parse-paste', async (req: Request, res: Response) => {
    try {
      const user = await verifyFirebaseRequestUser(req);
      const { pastedContent, qrRawInput } = req.body as {
        pastedContent?: string;
        qrRawInput?: string;
      };
      if (!pastedContent || pastedContent.trim().length < 15) {
        return res.status(400).json({ error: 'Cole o texto ou HTML completo da nota fiscal.' });
      }
      const { adapter } = await createActiveStorageAdapter(user);
      const [categories, aliases] = await Promise.all([
        adapter.listCategories(),
        adapter.listAliases(),
      ]);
      const qrDecoded = qrRawInput ? decodeNfceQrCode(qrRawInput) : null;
      const draft = await processPastedReceiptInput(
        pastedContent,
        categories.map((c) => c.name),
        aliases,
        qrDecoded
      );
      return res.json({ draft, qrDecoded });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao interpretar texto da nota';
      console.error('[API /api/receipts/parse-paste]', message);
      if (message.startsWith('DRIVE_AUTH_REQUIRED')) {
        return res.status(428).json({ error: message, code: 'DRIVE_AUTH_REQUIRED' });
      }
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/receipts/parse-image', async (req: Request, res: Response) => {
    try {
      const user = await verifyFirebaseRequestUser(req);
      const { base64Data, mimeType, qrRawInput } = req.body as {
        base64Data?: string;
        mimeType?: string;
        qrRawInput?: string;
      };
      if (!base64Data || !mimeType) {
        return res.status(400).json({ error: 'Imagem ou PDF do cupom é obrigatório.' });
      }
      const allowedMimes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
      if (!allowedMimes.includes(mimeType)) {
        return res.status(400).json({ error: 'Formato não suportado. Use JPG, PNG, WEBP ou PDF.' });
      }

      const { adapter } = await createActiveStorageAdapter(user);
      const [categories, aliases] = await Promise.all([
        adapter.listCategories(),
        adapter.listAliases(),
      ]);

      const extracted = await extractReceiptFromImageOrPdf(
        base64Data,
        mimeType,
        categories.map((c) => c.name),
        aliases
      );

      const qrDecoded = qrRawInput ? decodeNfceQrCode(qrRawInput) : null;
      if (qrDecoded) {
        extracted.fiscalKey = extracted.fiscalKey || qrDecoded.fiscalKey;
        extracted.cnpj = extracted.cnpj || qrDecoded.cnpjFormatted;
        extracted.nfceNumber = extracted.nfceNumber || qrDecoded.nfceNumber;
        extracted.series = extracted.series || qrDecoded.series;
        extracted.state = extracted.state || qrDecoded.ufAbbr;
        extracted.qrCodeUrl = qrDecoded.isUrl ? qrDecoded.rawInput : extracted.qrCodeUrl;
      }

      const sp = getSaoPauloParts(extracted.issuedAt || undefined);
      extracted.issuedAt = sp.isoLocal;
      extracted.competenceMonth = sp.competenceMonth;

      return res.json({ draft: extracted, qrDecoded });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao analisar imagem do cupom';
      console.error('[API /api/receipts/parse-image]', message);
      if (message.startsWith('DRIVE_AUTH_REQUIRED')) {
        return res.status(428).json({ error: message, code: 'DRIVE_AUTH_REQUIRED' });
      }
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/receipts/categorize-manual', async (req: Request, res: Response) => {
    try {
      const user = await verifyFirebaseRequestUser(req);
      const { items } = req.body as { items?: { rawName: string; rawUnit?: string }[] };
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'Informe ao menos um item para categorizar.' });
      }
      const { adapter } = await createActiveStorageAdapter(user);
      const [categories, aliases] = await Promise.all([
        adapter.listCategories(),
        adapter.listAliases(),
      ]);
      const result = await categorizeManualItemsWithAi(
        items,
        categories.map((c) => c.name),
        aliases
      );
      return res.json({ categorized: result });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao categorizar itens';
      console.error('[API /api/receipts/categorize-manual]', message);
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/chat', async (req: Request, res: Response) => {
    try {
      const user = await verifyFirebaseRequestUser(req);
      const { message, history } = req.body as {
        message?: string;
        history?: Array<{ role: 'user' | 'model'; text: string }>;
      };
      if (!message || !message.trim()) {
        return res.status(400).json({ error: 'Mensagem vazia.' });
      }
      const outcome = await runMcpChatTurn(message.trim(), history || [], user);
      return res.json(outcome);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro no chat IA';
      if (message.startsWith('DRIVE_AUTH_REQUIRED')) {
        return res.status(428).json({ error: message, code: 'DRIVE_AUTH_REQUIRED' });
      }
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/chat/confirm', async (req: Request, res: Response) => {
    try {
      const user = await verifyFirebaseRequestUser(req);
      const { token } = req.body as { token?: string };
      if (!token) return res.status(400).json({ error: 'Token de confirmação ausente.' });

      const verified = verifyPendingActionToken(token, user.uid);
      if (verified.actionType === 'insert_income') {
        const result = await executeMcpTool('inserir_receita', verified.payload, user, false);
        return res.json({ ok: true, result });
      }
      if (verified.actionType === 'create_category') {
        const result = await executeMcpTool('salvar_categoria', verified.payload, user, false);
        return res.json({ ok: true, result });
      }
      return res.status(400).json({ error: 'Tipo de ação pendente não suportado.' });
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Falha ao confirmar ação do chat',
      });
    }
  });

  app.post('/api/insights/monthly', async (req: Request, res: Response) => {
    try {
      const user = await verifyFirebaseRequestUser(req);
      const { competenceMonth } = req.body as { competenceMonth?: string };
      const { adapter, config } = await createActiveStorageAdapter(user);
      const summary = await computeMonthlySummary(adapter, config.monthlyBudget, competenceMonth);
      const insight = await generateMonthlyAiInsight(summary);
      return res.json({ insight, summary });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao gerar resumo mensal';
      if (message.startsWith('DRIVE_AUTH_REQUIRED')) {
        return res.status(428).json({ error: message, code: 'DRIVE_AUTH_REQUIRED' });
      }
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/admin/migrate-storage', async (req: Request, res: Response) => {
    try {
      const user = await verifyFirebaseRequestUser(req);
      if (user.role !== 'admin') {
        return res.status(403).json({ error: 'Apenas administradores podem migrar o armazenamento.' });
      }
      const { fromMode, toMode } = req.body as { fromMode: StorageMode; toMode: StorageMode };
      if (!fromMode || !toMode || fromMode === toMode) {
        return res.status(400).json({ error: 'Selecione origem e destino diferentes para migração.' });
      }

      const sourceAdapter =
        fromMode === 'drive'
          ? new GoogleDriveStorageAdapter(user)
          : new FirestoreStorageAdapter(user);
      const targetAdapter =
        toMode === 'drive'
          ? new GoogleDriveStorageAdapter(user)
          : new FirestoreStorageAdapter(user);

      const snapshot = await sourceAdapter.getAllSnapshot();
      let migratedPurchases = 0;
      let skippedDuplicates = 0;
      let migratedIncomes = 0;

      for (const cat of snapshot.categories) {
        await targetAdapter.upsertCategory(cat, user);
      }

      const existingTargetIncomes = await targetAdapter.listIncomes();
      const targetIncomeIds = new Set(existingTargetIncomes.map((i) => i.id));
      for (const inc of snapshot.incomes) {
        if (!targetIncomeIds.has(inc.id)) {
          await targetAdapter.insertIncome(
            {
              id: inc.id,
              name: inc.name,
              amount: inc.amount,
              receivedAt: inc.receivedAt,
              competenceMonth: inc.competenceMonth,
              paymentMethod: inc.paymentMethod,
              notes: inc.notes,
              status: inc.status,
              addedByUid: inc.addedByUid || user.uid,
              addedByEmail: inc.addedByEmail || user.email,
              addedByName: inc.addedByName || user.displayName,
            },
            user
          );
          migratedIncomes++;
        }
      }

      for (const p of snapshot.purchases) {
        const dup = await targetAdapter.checkDuplicate(p.fiscalKey, p.dedupHash);
        if (dup) {
          skippedDuplicates++;
          continue;
        }
        const childItems = snapshot.items.filter((it) => it.purchaseId === p.id);
        await targetAdapter.insertPurchaseAtomic(
          {
            ...p,
            addedByUid: user.uid,
            addedByEmail: user.email,
            addedByName: user.displayName,
          },
          childItems.map((it) => ({
            ...it,
            categoryId: it.categoryId || slugifyCategory(it.category || 'Diversos'),
            addedByUid: user.uid,
          })),
          `Migração ${fromMode} -> ${toMode}: ${p.storeName}`
        );
        migratedPurchases++;
      }

      return res.json({
        ok: true,
        migratedPurchases,
        skippedDuplicates,
        migratedIncomes,
        categoriesSynced: snapshot.categories.length,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro durante migração';
      if (message.startsWith('DRIVE_AUTH_REQUIRED')) {
        return res.status(428).json({ error: message, code: 'DRIVE_AUTH_REQUIRED' });
      }
      return res.status(500).json({ error: message });
    }
  });

  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`CasaConta IA server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
