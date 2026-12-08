# Dashboard financeiro da família: especificação detalhada  
## Filtros globais (barra fixa no topo)  
* **Mês de competência**: seletor com setas ‹ ›. Filtra por competenceMonth (ex.: 2026-12).  
* **Pessoa**: todos ou um addedByUid.  
* **Loja**: opcional, usada nas telas de compras e preços.  
* Todas as consultas usam status == "active".  
## Telas  
## 1. Visão geral (tela inicial)  
**Linha de cartões (KPIs)**  

| Cartão | Cálculo | Fonte |
| --------------------- | --------------------------------- | ----------------------------------------- |
| Receitas | soma de amount no mês | incomes |
| Despesas | soma de totalAmount no mês | purchases (+ bills pagas, quando existir) |
| Saldo | receitas − despesas | calculado |
| Taxa de poupança | saldo ÷ receitas × 100 | calculado |
| Orçamento usado | despesas ÷ monthlyBudget | config |
| Economia com pesquisa | soma da economia realizada no mês | items + priceQuotes |
  
Cada cartão mostra a variação contra o mês anterior (▲▼ com % e cor). Para despesa, subir é vermelho; para receita, subir é verde.  
**Gráficos**  
* **Receita × despesa dos últimos 12 meses** (barras agrupadas, com linha do saldo). Lê monthlySummaries.  
* **Despesas por categoria** (rosca com as 6 maiores e "outras"). Clicar numa fatia abre a tela de Categorias já filtrada.  
* **Ritmo do mês**: linha do gasto acumulado por dia contra a linha ideal (monthlyBudget ÷ dias do mês). Mostra se estão gastando mais rápido do que o planejado.  
**Painel de alertas (lista curta)**  
* Categoria acima de 80% ou 100% do monthlyLimit  
* Contas vencendo em até 7 dias ou atrasadas  
* Produto recorrente comprado acima do melhor preço conhecido  
* Cotação de preço perto de expirar (validUntil)  
* Compra com possível duplicidade (duplicateOverrideReason preenchido)  
**Últimas movimentações**: 8 lançamentos entre compras e receitas, com ícone, loja ou nome, data, valor e quem lançou.  
## 2. Receitas  
* **Cartões**: total do mês, maior receita, número de lançamentos.  
* **Por fonte**: barras horizontais (salário, freela, aluguel etc.). Exige o campo source sugerido antes.  
* **Fixas × variáveis**: duas barras empilhadas, com type.  
* **Por forma de recebimento**: PIX, transferência, dinheiro (paymentMethod).  
* **Tabela**: nome, valor, data, forma, quem lançou, observações. Ordenável, com busca e botão "Nova receita".  
* **Previsto × realizado**: possível se existir uma coleção de receitas recorrentes esperadas.  
## 3. Compras (despesas de mercado e afins)  
* **Cartões**: total gasto, número de compras, ticket médio (totalAmount ÷ nº de compras), total de descontos (receiptGlobalDiscount + itemDiscount), impostos estimados (estimatedTaxesTotal).  
* **Tabela de compras**: data, loja, cidade, forma de pagamento, itens, total, quem lançou. Clicar numa linha abre o detalhe.  
* **Detalhe da compra** (painel lateral):  
    * Cabeçalho: loja, CNPJ, endereço, data e hora, chave fiscal, link do QR Code.  
    * Lista de itens: nome canônico, quantidade, unidade, preço unitário, total, categoria. A categoria é editável na linha.  
    * Rodapé: bruto, desconto global, total, forma de pagamento, troco.  
* **Por forma de pagamento**: rosca (débito, crédito, Pix, dinheiro).  
* **Por dia da semana ou por loja**: barras, para ver padrões de consumo.  
* **Botão "Adicionar compra"**: ler QR Code da NFC-e ou lançamento manual.  
## 4. Categorias e orçamento  
* **Lista de categorias** com barra de progresso: gasto = soma(netItemTotal) por categoryId contra monthlyLimit.  
    * Verde até 79%, amarelo de 80% a 99%, vermelho a partir de 100%.  
    * Se monthlyLimit == 0, exibir "sem limite" em cinza e não gerar alerta.  
* **Detalhe da categoria**: evolução dos últimos 6 meses, produtos que mais pesam (top 10 por netItemTotal), lojas onde mais gasta.  
* **Edição**: definir monthlyLimit direto na linha.  
* **Aviso de inconsistência**: se a soma dos itens difere do total das compras, mostrar a linha "Descontos e ajustes" para fechar a conta.  
## 5. Onde comprar mais barato (tela diferencial)  
**Cartões**  
* **Economia perdida no mês**: (unitNormalizedPrice pago − melhor preço conhecido) × quantidade, somada apenas onde for positiva.  
* **Economia realizada**: (média histórica − preço pago) × quantidade, somada onde for positiva.  
* **Produtos monitorados**: quantos canonicalName têm ao menos 2 preços.  
**Ranking de lojas**: barras horizontais com a loja e o número de produtos em que ela teve o menor preço. Abaixo, o **índice de preço** por loja (100 = média geral), para comparar lojas mesmo quando vendem coisas diferentes.  
**Tabela "Melhor preço por produto"**  

| Produto | Último pago | Melhor preço | Onde | Diferença | Situação |
| ------------------------- | ----------- | ------------ | ------------------ | --------- | ----------------- |
| Papel Higiênico Neve 16un | R$ 38,99 | R$ 36,90 | Atacadão (cotação) | +5,7% | 🔴 pagou mais caro |
  
	•	Melhor preço = menor unitNormalizedPrice entre items dos últimos 90 dias e priceQuotes com validUntil no futuro.  
* Filtros: categoria, só recorrentes, só com economia possível.  
**Detalhe do produto** (ao clicar)  
* Gráfico de linha do preço unitário ao longo do tempo, uma série por loja.  
* Linhas de referência: média, mínimo e preço-alvo.  
* Lista de cotações ativas e botão "Nova cotação".  
**Lista de compras inteligente**  
* O usuário marca produtos recorrentes. A tela agrupa por loja recomendada e mostra o total estimado por loja e o total geral.  
* Opção alternativa: "uma loja só" para comparar quanto custaria comprar tudo no mesmo lugar.  
## 6. Contas a pagar (depende da coleção bills)  
* **Calendário mensal** com pontos coloridos nos dias de vencimento.  
* **Linhas de tempo**: atrasadas, hoje, próximos 7 dias, próximos 30 dias.  
* **Fluxo de caixa projetado**: saldo atual + receitas previstas − contas pendentes, em linha até o fim do mês.  
* **Recorrência**: ao pagar uma conta recorrente, gerar a do mês seguinte automaticamente.  
* **Parcelamentos**: parcelas pagas ÷ total e saldo restante.  
## 7. Configurações e administração  
* Orçamento mensal geral e fuso horário (config).  
* Usuários autorizados e papéis (authorizedEmails).  
* Gestão de apelidos de produto (productAliases): corrigir nome e categoria, com opção de reprocessar itens antigos.  
* Log de auditoria (auditLogs), com filtro por ação e usuário.  
* Modo de armazenamento e pasta do Drive.  
## Consultas principais  
**Soma de receitas do mês** (aggregation query via REST runAggregationQuery):  
```
{
  "structuredAggregationQuery": {
    "aggregations": [{ "alias": "total", "sum": { "field": { "fieldPath": "amount" } } }],
    "structuredQuery": {
      "from": [{ "collectionId": "incomes" }],
      "where": { "compositeFilter": { "op": "AND", "filters": [
        { "fieldFilter": { "field": { "fieldPath": "status" }, "op": "EQUAL", "value": { "stringValue": "active" } } },
        { "fieldFilter": { "field": { "fieldPath": "competenceMonth" }, "op": "EQUAL", "value": { "stringValue": "2026-12" } } }
      ] } }
    }
  }
}
```
**Resumo por categoria**: o Firestore não faz GROUP BY. Há duas saídas:  
1. Buscar os itens do mês (status + competenceMonth) e agrupar no navegador. Funciona bem até algumas centenas de itens por mês.  
2. Manter monthlySummaries/{YYYY-MM} com byCategory: { alimentacao: 1234.56, ... }, atualizado com FieldTransform increment no mesmo commit da compra. É o caminho recomendado.  
**Histórico de preço de um produto**: items com canonicalName == X, ordenado por purchasedAt desc, limite de 50.  
**Cotações válidas**: priceQuotes com status == active e validUntil >= agora, filtrando por canonicalName.  
## Estrutura sugerida de monthlySummaries/{YYYY-MM}  
```
{
  "incomeTotal": 5000.0,
  "expenseTotal": 788.57,
  "purchasesCount": 1,
  "discountTotal": 1.5,
  "byCategory": { "alimentacao": 788.57 },
  "byPayment": { "Cartão de Débito": 788.57 },
  "byUser": { "uid_do_usuario": 788.57 },
  "updatedAt": "Timestamp"
}
```
Se uma compra for cancelada (status diferente de active) ou editada, o commit deve aplicar o incremento inverso.  
## Comportamento e experiência  
* **Celular primeiro**: cartões em duas colunas, gráficos em largura total, tabelas viram listas de cartões.  
* **Estados vazios**: mensagens como "Nenhuma receita neste mês" com botão de ação.  
* **Carregamento**: esqueletos nos cartões; gráficos carregam depois dos KPIs.  
* **Tempo real**: onSnapshot apenas em monthlySummaries do mês atual e na lista de alertas. O resto, sob demanda, para economizar leituras.  
* **Permissões**: o acesso só abre para e-mails ativos em authorizedEmails; papéis diferentes (por exemplo, só leitura) escondem os botões de edição.  
* **Formato**: moeda em R$ com vírgula decimal, datas em dd/mm/aaaa, fuso America/Sao_Paulo (cuidado com competenceMonth perto da virada do mês).  
## Ordem de construção recomendada  
1. Visão geral, Receitas e Compras (já têm dados no modelo atual)  
2. Categorias e orçamento  
3. priceQuotes e a tela "Onde comprar mais barato"  
4. bills e a tela de contas a pagar  
5. Alertas e lista de compras inteligente  
Posso agora montar um protótipo interativo em HTML com dados de exemplo seguindo esse modelo, começando pela Visão geral e pela tela de preços. Quer que eu faça isso?  
