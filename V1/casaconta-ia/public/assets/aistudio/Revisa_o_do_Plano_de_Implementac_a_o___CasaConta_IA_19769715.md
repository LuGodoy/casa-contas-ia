# Revisão do Plano de Implementação — CasaConta IA

Análise de falhas do arquivo `implementation_plan (2).md`. A estrutura geral é boa, mas há falhas de lógica, contradições internas e riscos de segurança. Os itens estão ordenados por gravidade.

Premissas confirmadas: o administrador escolhe um único armazenamento, Drive ou Firestore, e o Drive é uma conta familiar única. Os itens 1, 2, 3, 6 e 16 foram ajustados.

## 🔴 Falhas críticas

1. **O bloqueio "atômico" não existe no modo Google Drive.** O Drive não tem transações nem escrita condicional confiável. Dois membros gravando no mesmo JSON causam *last-write-wins*, e uma nota pode sobrescrever outra, o que é pior que duplicar. Mesmo com uma conta familiar única, vários membros escrevem ao mesmo tempo; um mutex em memória só funciona se o servidor tiver uma única instância. Alternativas: serializar escritas com um lock (por exemplo, um documento no Firestore), usar controle de versão do arquivo com retry, ou dividir o JSON em um arquivo por mês ou por nota.
2. **O escopo `drive.file` deixa de ser um problema com a conta familiar única, mas restam riscos com o token.** Se o servidor usa o token dessa conta para criar e acessar o arquivo, os membros não precisam de acesso direto ao Drive. Restam dois riscos: o refresh token fica guardado no servidor (use um cofre de segredos) e, se o app OAuth estiver em modo de teste, o token expira em 7 dias. Uma conta de serviço com pasta compartilhada é mais estável. Defina também quem guarda a senha e o 2FA da conta familiar.
3. **A configuração depende do armazenamento que ela mesma escolhe.** `storageMode` e `authorizedEmails` precisam existir antes de saber onde ler os dados. No modo Drive, o diagrama não mostra onde ficam a autenticação e a lista de e-mails. Como a escolha é exclusiva (um armazenamento por vez), a configuração e a lista de e-mails autorizados devem ficar num local fixo, independente dela: por exemplo, Firebase Auth para identidade e um documento de configuração no Firestore. Se o Firestore deve ser evitado por completo no modo Drive, guarde a configuração no próprio arquivo do Drive e mantenha cache no servidor.
4. **Três definições diferentes de `dedupSignature`:**
   - Resumo e seção 3: `cnpj + data + hora_minuto + valor`
   - Seção 4: `CNPJ + data + total + contagem de itens`
   - Nomes inconsistentes: `dedupKey` versus `dedupSignature`

   Além disso, a assinatura com nome do estabelecimento (foto/manual) é frágil: o OCR varia e a contagem de itens muda. Isso gera falsos negativos (duplicata passa) e falsos positivos (dois cafés de R$ 5,00 no mesmo minuto são bloqueados). A "proibição absoluta" é inviável sem chave fiscal. Defina uma única fórmula e permita override justificado nesses casos.
5. **Duplicata entre identificadores diferentes.** A mesma nota escaneada pelo QR (ID = chave) e depois por foto sem chave legível (ID = assinatura) gera dois registros. Todo registro com chave deve checar também a assinatura. Como o Firestore só garante unicidade pelo ID do documento, a assinatura precisa de um documento-índice (`dedup/{hash}`) gravado na mesma transação.
6. **Contradição sobre as regras do Firestore.** O plano diz que "todas as leituras e escritas trafegam pelo MCP" (provavelmente via Admin SDK, que ignora as regras de segurança) e, ao mesmo tempo, vende "Regras Zero-Trust" e "tempo real compartilhado". No modo Firestore, decida: ou o cliente lê direto do Firestore (e as regras importam), ou tudo passa pelo servidor.
7. **Falta atomicidade entre compra e itens.** Compra e itens são coleções separadas, sem batch ou transação. Uma falha no meio deixa itens órfãos, e um retry duplica itens (IDs não determinísticos). Use um `WriteBatch` ou grave os itens como subcoleção, com IDs determinísticos (`{purchaseId}_{n}`).
8. **SSRF.** O servidor busca uma URL fornecida pelo usuário. Sem allowlist de domínios (`*.fazenda.*.gov.br`), é possível apontar para serviços internos. Isso não está mencionado.
9. **Injeção de prompt com ferramentas de escrita.** Texto de cupom ou HTML colado vai para o Gemini, que tem acesso a tools de escrita. A "confirmação antes de salvar" não pode ser só instrução no prompt; precisa ser imposta no servidor (por exemplo, token de confirmação emitido pela UI). `addedByEmail` e `storageMode` devem ser injetados pelo servidor, nunca passados pelo modelo.

## 🟠 Falhas importantes

10. **Validação da chave de acesso incompleta.** Falta checar o dígito verificador (módulo 11), o DV do CNPJ, o código de UF e se a chave bate com o CNPJ e o número lidos. Em fotos, isso é essencial: um dígito errado do OCR produz uma chave "nova" e fura o anti-duplicidade.
11. **Estrutura do parâmetro `p=`.** O plano trata como "44 dígitos", mas o `p=` é separado por `|` (chave, versão, ambiente, hash, e variantes para contingência offline). SP também teve CF-e-SAT (modelo 59), e o plano só fala em NFC-e (65).
12. **Fórmula matemática ambígua.** `soma(itens.totalPrice) - discountTotal + otherCharges` pode contar descontos em dobro, já que itens têm `discount` próprio. Defina se `totalPrice` é bruto ou líquido e fixe uma tolerância de arredondamento (por exemplo, R$ 0,01).
13. **Unidades limitadas a `KG|LT|UN`.** Notas reais trazem CX, PCT, G, ML, DZ, PC e outras. Guarde `rawUnit` e normalize separadamente.
14. **"Tributos Pagos" está errado.** O valor na NFC-e é o tributo *incidente estimado* (Lei 12.741), não o pago. Renomeie.
15. **Notas canceladas.** Não há campo de status da nota; uma NFC-e cancelada não deveria contar nos gastos.
16. **Trocar de armazenamento sem migração.** Os dados ficam divididos e a checagem de duplicidade só vê o modo ativo. Como a escolha é exclusiva, a troca exige migração com verificação de duplicidade (ou ser bloqueada após o primeiro uso) e uma regra para o que acontece com o histórico antigo.
17. **Sem edição, exclusão ou auditoria.** O que acontece com uma nota salva errada? Se for apagada, pode ser reescaneada? Definir exclusão lógica, quem pode apagar (admin x membro) e um log de auditoria.
18. **Administração.** `adminEmail` é singular: falta bootstrap do primeiro admin (variável de ambiente), proteção contra remover o último admin, normalização de e-mail (minúsculas) e exigência de `email_verified`.
19. **Scraping da SEFAZ.** O fluxo principal depende de buscar o portal a partir de IP de nuvem, que o próprio plano admite ser bloqueado por WAF. Trate a colagem de texto/foto como caminho principal, não como contingência. O diagrama cita "Parser SP/PR", mas o texto só cobre SP.
20. **LGPD.** Cupons podem conter o CPF do consumidor, que seria enviado ao Gemini e armazenado. Não há política de mascaramento ou retenção.

## 🟡 Falhas menores

- **Identificador do modelo:** não foi possível confirmar `gemini-4-hydrogen`. Verifique na documentação oficial e coloque em variável de ambiente, não fixo no código.
- **Contraste (WCAG):** esmeralda `#059669` (\~3,8:1) e âmbar `#D97706` (\~3,2:1) sobre branco ficam abaixo de 4,5:1 para texto pequeno. Use tons mais escuros para texto.
- **Orçamento:** `monthlyBudget` (global) e `monthlyLimit` (por categoria) coexistem, mas o alerta de 80% e 100% não diz qual usa.
- **Fuso horário:** `issuedAt` e a assinatura devem usar `America/Sao_Paulo`, ou notas perto da virada do mês caem no mês errado.
- **Comparador de preços:** `normalizedName` gerado por IA é não determinístico. Faltam cache de categorização, correção manual e preço normalizado por kg/L.
- **Desempenho no Drive:** ler o JSON inteiro a cada consulta não escala.

## ⚪ Lacunas do plano

Faltam: fases/MVP (o escopo é grande demais para uma entrega só), hospedagem e gestão de segredos, estratégia de testes (casos de duplicidade concorrente, notas reais de SP), limites de custo e de taxa (Gemini, Drive), backup/exportação e critérios de aceite.

Recomenda-se também suavizar a promessa de "Zero duplicidade". Com chave fiscal ela é garantível; sem chave, só é possível reduzir o risco.

## Próximo passo sugerido

Reescrever o plano já corrigido, começando pelos pontos críticos (1 a 9).
