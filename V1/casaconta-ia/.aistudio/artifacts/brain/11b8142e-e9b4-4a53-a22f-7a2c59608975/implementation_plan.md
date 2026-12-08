# Plano de Implementação — CasaConta IA (Controle Financeiro & QR Compras Familiar)

Aplicativo web colaborativo para gestão financeira familiar que integra **entrada rápida de compras via QR Code (NFC-e / CF-e-SAT), texto/foto do cupom e lançamento manual** (`qr-compras`) com **controle de itens, categorias, receitas e comparador de preços** (`controle-financeiro-familiar`). Opera sobre uma arquitetura **MCP (Model Context Protocol)** com **validação rigorosa pré-armazenamento**, escolha administrativa exclusiva entre **Firebase Firestore** ou **Google Drive**, controle de acesso por **e-mails autorizados pelo administrador** e proteções contra duplicidade, SSRF, concorrência e vazamento de dados pessoais (LGPD).

---

### Decisões Confirmadas & Correções de Auditoria Incorporadas

> [!IMPORTANT]
> Esta revisão endereça integralmente os riscos de concorrência, segurança, validação fiscal e arquitetura apontados na auditoria técnica:
> 1. **Núcleo de Controle Fixo + Armazenamento Financeiro Dual**: Identidade (Firebase Auth), lista de e-mails autorizados, configuração do modo de armazenamento (`firestore` ou `drive`), locks otimistas e log de auditoria residem em uma **camada de controle fixa** (Firestore), evitando dependência circular. Os dados financeiros (compras, itens, receitas, categorias e dicionário de produtos) residem exclusivamente no armazenamento escolhido pelo administrador.
> 2. **MCP Real Sem Contradizer Regras Zero-Trust**: No modo **Firestore**, o servidor MCP repassa o **Firebase ID Token** do usuário autenticado via API oficial do Firestore (sem uso de Admin SDK privilegiado), garantindo que as **Regras de Segurança Zero-Trust (`firestore.rules`)** continuem sendo aplicadas em 100% das leituras e escritas, além de permitir leitura em tempo real na interface.
> 3. **Concorrência & Particionamento no Modo Google Drive**: O usuário conecta a conta Google familiar via OAuth (`drive.file`, token mantido exclusivamente em memória na sessão, sem guardar refresh token ou senha no servidor). Os dados no Drive são particionados em pasta própria (`manifesto + arquivos mensais YYYY-MM`) com **lock transacional no núcleo de controle + checagem de versão/ETag (`headRevisionId`)** antes de gravar, evitando perda por *last-write-wins*.
> 4. **Anti-Duplicidade Honesta e Cruzada**:
>    - **Com Chave Fiscal (NFC-e 65 / CF-e-SAT 59)**: Validação completa por **Módulo 11 (DV)**, código IBGE de UF, DV do CNPJ e cruzamento com o CNPJ/número da nota. O registro usa índice único determinístico (`dedupFiscal/{chave44}`), garantindo **bloqueio determinístico** contra notas repetidas.
>    - **Sem Chave Fiscal (Foto sem QR legível / Manual)**: Geração de assinatura única `dedupHash` (`SHA-256(normaliza(cnpjOuLoja) | dataLocalYYYYMMDD | totalEmCentavos)`), também checada e gravada atomicamente no índice `dedupSig/{dedupHash}`. Como compras reais distintas no mesmo dia e valor podem ocorrer (ex.: dois cafés iguais), gera **alerta bloqueante suave com opção de override justificado e auditado**, e detecta duplicidade cruzada quando a mesma nota é lançada uma vez por QR Code e depois por foto.
> 5. **Proteção contra SSRF e Prompt Injection**:
>    - Busca de URLs da SEFAZ restrita a **allowlist estrita de domínios oficiais fazendários** (`*.fazenda.*.gov.br`, `*.sefaz.*.gov.br`, `*.sefa.*.gov.br`), somente HTTPS, bloqueando IPs privados/internos.
>    - Extração de texto/HTML/imagem de cupom roda com modelo **sem ferramentas de escrita**. No Chat IA, ferramentas de escrita geram apenas um **rascunho assinado (`pendingActionToken`)** que só grava após clique explícito do usuário na interface; `addedByEmail` e `storageMode` são sempre injetados pelo servidor a partir da sessão verificada.

---

### 1. Visão Geral & Conceito Central

- **Página Principal = Entrada de Dados**: Ao entrar (após login Google e verificação na lista de e-mails autorizados), o usuário cai direto na tela de registro:
  - **QR Code / Link NFC-e ou CF-e-SAT**: Decodificação imediata do parâmetro `p=` separado por `|` (chave de 44 dígitos, versão, ambiente — alertando se homologação —, valor de contingência, CNPJ, UF, série e número) + tentativa de leitura na SEFAZ (com parsers dedicados SP e PR). Reconhecendo que IPs em nuvem sofrem bloqueios WAF da SEFAZ-SP (`Request Rejected`), a **colagem direta do texto/HTML da nota aberta no celular** e a **foto/PDF do cupom** são tratadas como fluxos principais de primeira classe, preservando a chave decodificada.
  - **Foto / PDF do Cupom**: Extração multimodal com Gemini + mascaramento automático de CPF do consumidor antes de persistir (LGPD).
  - **Lançamento Manual**: Compra rápida ou Receita (`nome`, `valor`, `data`, `forma de recebimento`).
- **Painel de Validação Pré-Armazenamento (Portão Obrigatório)**: Nenhuma nota é salva sem passar pela revisão visual e matemática com fórmula única e sem dupla contagem:
  - Cada item registra `grossItemTotal` (`quantidade × preço unitário`), `itemDiscount` (`≥ 0`) e `netItemTotal` (`grossItemTotal - itemDiscount`).
  - Conferência: `soma(itens.netItemTotal) - receiptGlobalDiscount + otherCharges == totalAmount` (tolerância de arredondamento `± R$ 0,01`).
  - Preservação de unidade original (`rawUnit`: `CX`, `PCT`, `G`, `ML`, `DZ`, `UN`, `KG`, `LT`) + normalização com fator de conversão para unidade base (`KG`, `LT`, `UN`).
- **Dashboard Dedicado & Comparador**: Painel analítico com Receitas, Despesas, Saldo, **Tributos Incidentes Estimados (Lei 12.741)**, alertas claros de orçamento (global e por categoria com `monthlyLimit` definido, em 80% e 100%), fuso horário padronizado `America/Sao_Paulo` e **Comparador de Preços** com dicionário canônico de produtos da família (`productAliases`, editável manualmente + cache de categoria por produto).
- **Chat IA via MCP**: Assistente conversacional que consulta compras, itens, tributos, receitas e comparativos de preço por ferramentas MCP somente-leitura, ou prepara lançamentos para confirmação explícita na UI.

---

### 2. Experiência do Usuário & Design Visual

- **Ordem das Seções na Navegação**:
  1. **Entrada de Dados *(Home)*** — Captura (QR/URL, Texto/HTML SEFAZ, Foto/PDF, Manual de Compra/Receita) + Revisão & Validação Obrigatória.
  2. **Dashboard** — Resumo mensal (`America/Sao_Paulo`), alertas de orçamento global/categoria, gráficos de categorias/estabelecimentos/pagamentos, tributos incidentes estimados e resumo IA.
  3. **Histórico & Comparador** — Notas fiscais (ativas, canceladas e exclusão lógica para administradores), tabela densa de itens, receitas e comparador de preços normalizado por kg/L/un com edição de aliases.
  4. **Chat IA (MCP)** — Perguntas em português sobre os dados reais + fluxo assistido de criação com cartão de confirmação obrigatória.
  5. **Administração *(Admins)*** — Gestão de múltiplos administradores e e-mails autorizados (normalizados em minúsculas, protegendo contra remover o último admin), alternância de armazenamento (**Firestore** ↔ **Google Drive**) com assistente de migração/deduplicação, categorias, orçamento, auditoria e exportação/backup (JSON/CSV).
- **Acessibilidade, Contraste (WCAG AA ≥ 4.5:1) & Tipografia**:
  - *Paleta (60-30-10)*: 60% fundo branco/cinza-gelo (`#FFFFFF` / `#F8FAFC`), 30% superfícies de elevação única com borda `1px` (`#E2E8F0`) e texto em ardósia (`#0F172A` / `#475569`), 10% acento e semântica calibrados para contraste AA em texto: Esmeralda escuro (`#047857`) em textos e botões sólidos com texto branco, Âmbar escuro (`#B45309`) para avisos ≥ 80% / divergências, Carmim escuro (`#B91C1C`) para erros impeditivos / duplicidade / orçamento excedido — sempre acompanhados de rótulo textual e ícone.
  - *Tipografia*: `Plus Jakarta Sans` (títulos com `text-wrap: balance`), `DM Sans` (interface e tabelas) e `JetBrains Mono` (`tabular-nums`) para valores em `R$`, CNPJ, chaves e quantidades.

---

### 3. Decisões de Produto & Trade-offs

- **Controle de Acesso e Configuração Isolados do Armazenamento Escolhido**:
  - *Por quê*: Impede que a lista de e-mails permitidos e a escolha do motor (`storageMode`) dependam de si mesmas, garantindo que o login e o bloqueio de usuários não autorizados aconteçam antes de qualquer leitura no Firestore ou no Google Drive.
- **Identidade Repassada no MCP (Zero Bypass das Regras de Segurança)**:
  - *Por quê*: Ao executar operações no Firestore usando o ID Token do próprio usuário logado (em vez de credencial mestra no backend), todas as regras de esquema, autorização por e-mail verificado e imutabilidade em `firestore.rules` continuam blindando o banco.
- **Particionamento Mensal + Lock no Google Drive**:
  - *Por quê*: Ler e gravar um único JSON monolítico no Drive não escala e causa perda de dados em edições simultâneas. Dividir por mês (`ledger_YYYY-MM.json` + `manifest.json`) com lock no núcleo de controle e verificação de revisão no Drive reduz o payload e evita sobrescritas acidentais.
- **Troca de Armazenamento com Assistente de Migração**:
  - *Por quê*: Alternar entre Firestore e Drive sem migrar dividiria o histórico e quebraria a detecção de notas duplicadas. A troca executa verificação e cópia de registros com deduplicação (ou exige escolha explícita sobre o histórico anterior antes de concluir).
- **Proteção LGPD no Pré-Processamento**:
  - *Por quê*: Cupons frequentemente contêm o CPF do comprador. O pré-processador mascara padrões de CPF no cliente/servidor antes de enviar texto ao modelo Gemini ou gravar no armazenamento.

---

### 4. Arquitetura Técnica, Dados & Fases de Entrega

- **Diagrama de Arquitetura**:

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                        Navegador (React + Tailwind)                        │
│                                                                              │
│  • Entrada de Dados (Home): QR (decodif. p=), Texto/HTML, Foto/PDF, Manual   │
│  • Portão Visual de Validação (Módulo 11, Matemática, Anti-Duplicidade)      │
│  • Dashboard, Histórico/Comparador, Chat IA (MCP) & Painel Admin             │
│  • Mascaramento prévio de CPF (LGPD) · Tokens OAuth apenas em memória        │
└───────────────┬──────────────────────────────────────────┬───────────────────┘
                │ Firebase ID Token + Drive Bearer Token   │ SDK Cliente (Tempo Real)
                ▼                                          ▼
┌─────────────────────────────────────────┐   ┌────────────────────────────────┐
│   Servidor Express + Extrator + MCP     │   │  Firebase Auth & Núcleo Fixo   │
│                                         │   │  (Sempre ativo no Firestore)   │
│  1. Anti-SSRF Allowlist (SEFAZ *.gov.br)│   │  • /config/app (storageMode)   │
│  2. Parser SP/PR + Gemini (sem tools)   │   │  • /authorizedEmails/{hash}    │
│     Modelo via env (GEMINI_MODEL)       │   │  • /locks/{id} & /auditLogs    │
│  3. Servidor MCP (@modelcontextprotocol)│   └────────────────┬───────────────┘
│     • Leitura direta (tools query)    │                    │
│     • Escrita só via PendingActionToken │                    │
└───────────┬─────────────────┬───────────┘                    │
            │                 │                                │
  [Modo: Firestore]     [Modo: Google Drive]                   │
            │                 │                                │
            ▼                 ▼                                │
┌────────────────────┐  ┌──────────────────────────────────┐   │
│ Firestore (Dados)  │  │ Google Drive API (drive.file)    │◄──┘ (Lock +
│ • Transação/Batch  │  │ • Pasta CasaConta_IA/            │  Configuração)
│   atômico:         │  │   - manifest.json (chaves/categ.)│
│   purchases/{id}   │  │   - ledger_YYYY-MM.json          │
│   items/{id}_{idx} │  │ • Escrita c/ lock + revisionId   │
│   dedupFiscal/{k}  │  │   + confirmação explícita de     │
│   dedupSig/{hash}  │  │   sobrescrita/exclusão           │
│ • Regras Zero-Trust│  └──────────────────────────────────┘
│   via User ID Token│
└────────────────────┘
```

- **Modelo de Dados & Consistência**:
  - **Núcleo Fixo**: `appConfig` (`storageMode`, `monthlyBudget`, `timezone: 'America/Sao_Paulo'`), `authorizedEmails` (`emailLower`, `role: 'admin' | 'member'`, `active`), `auditLogs` (ações de criação, exclusão lógica, override de duplicidade sem chave, alteração de acessos e migração), `locks`.
  - **Compra (`purchases`)**: `id` (`fiscalKey` quando válido ou UUID), `dedupHash`, `status` (`'active' | 'cancelled_sefaz' | 'deleted'`), `storeName`, `legalName`, `cnpj`, `address`, `city`, `state`, `fiscalModel` (`'65' | '59' | 'manual'`), `fiscalKey`, `nfceNumber`, `series`, `protocol`, `issuedAt`, `competenceMonth` (`YYYY-MM` em `America/Sao_Paulo`), `qrCodeUrl`, `source`, `grossTotal`, `receiptGlobalDiscount`, `otherCharges`, `totalAmount`, `paymentMethod`, `amountPaid`, `changeAmount`, `estimatedTaxesTotal` (Lei 12.741), `itemsCount`, `duplicateOverrideReason`, `addedByEmail`, `addedByName`.
  - **Itens (`items`)**: ID determinístico `{purchaseId}_{index}`, `purchaseId`, `status` (espelha compra), `storeName`, `city`, `purchasedAt`, `productCode`, `rawName`, `canonicalName`, `category`, `quantity`, `rawUnit`, `normalizedUnit` (`KG | LT | UN`), `conversionFactor`, `unitPrice`, `grossItemTotal`, `itemDiscount`, `netItemTotal`, `unitNormalizedPrice`.
  - **Índices, Receitas, Categorias & Aliases**: `dedupFiscal/{fiscalKey}`, `dedupSig/{dedupHash}`, `incomes`, `categories` (com `monthlyLimit` opcional), `productAliases` (cache determinístico de nome canônico e categoria corrigida pelo usuário).

- **Fases de Entrega, Limites, Backup & Critérios de Aceite**:
  - **Fase 1 — Base Segura & Entrada Principal**: Login Google, lista de e-mails autorizados pelo admin (com bootstrap e proteção ao último admin), tela inicial de Entrada de Dados (QR `p=`, colagem SEFAZ SP/PR, foto/PDF, manual), mascaramento LGPD de CPF, validação Módulo 11/CNPJ/matemática e gravação atômica com anti-duplicidade no **Firestore** via **MCP** + Regras Zero-Trust.
  - **Fase 2 — Armazenamento Dual (Google Drive) & Migração**: Conexão OAuth `drive.file`, particionamento mensal no Drive com lock + controle de revisão, confirmação explícita de alteração no Drive e assistente de migração com deduplicação.
  - **Fase 3 — Dashboard, Comparador, Chat IA & Auditoria**: Dashboard completo (`America/Sao_Paulo`), comparador por unidade normalizada com cache de aliases, Chat IA conectado ao MCP (escrita protegida por `pendingActionToken`), exclusão lógica/auditoria e exportação/backup (JSON/CSV).
  - **Limites & Backup**: Redimensionamento de imagens no cliente antes de enviar à IA, paginação por mês (`competenceMonth`), limite de histórico por turno no Chat e botão de exportação completa (JSON/CSV) para backup independente.
  - **Testes & Critérios de Aceite**:
    1. Validação unitária de chave NFC-e SP real (`35261216881767001340653070000403101000816443` — Módulo 11, UF 35, CNPJ `16.881.767/0013-40`, série 307, número 40310) e rejeição de chave com dígito adulterado;
    2. Bloqueio de SSRF para URLs fora da allowlist SEFAZ;
    3. Bloqueio de inserção duplicada (mesma chave em chamadas simultâneas e cruzamento QR vs. foto via `dedupHash`);
    4. Bloqueio de e-mail não autorizado e proteção contra remoção do último administrador;
    5. Chat IA executando consulta MCP sem permitir gravação direta sem confirmação na UI.
