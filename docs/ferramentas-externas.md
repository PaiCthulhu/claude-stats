# Ferramentas de fora: o que se descobriu

Este projeto lê arquivos e comandos de ferramentas que ele não controla: o CLI do Claude Code, o Claude Desktop e o
claude-swap. Este documento junta o comportamento observado delas que não está documentado em lugar nenhum e que
explica decisões do código. Cada seção diz quando foi visto; uma versão nova da ferramenta pode mudar isso, e aí a
seção precisa ser revista.

## `claude -p /usage` (leitura do %)

Visto em 27/10/2026.

- **Nunca teste no Git Bash.** O Git Bash converte argumento que começa com `/` em caminho do Windows: `/stats`
  chegou ao `claude` como `C:/Program Files/Git/stats`. O `claude` recebe isso como prompt, chama o modelo e gasta
  cota. Para conferir a saída à mão, use PowerShell ou cmd. O serviço não corre esse risco porque o argv é fixo e o
  spawn é sem shell (`src/usageProbe.js`).
- **stdin.** Com o stdin num pipe aberto e sem dados, o `claude -p` espera 3 s e avisa "no stdin data received".
  Por isso o spawn usa `stdio: ['ignore', 'pipe', 'pipe']`: com `'ignore'` ele recebe fim de arquivo na hora.
- **`--no-session-persistence`.** Sem ele, cada leitura grava um transcript em `projects/`, que a importação depois
  contaria como sessão.
- **Saída sem limites** (visto em 24/11/2026). Uma vez, o `/usage` saiu com código 0 e só com o cabeçalho ("You are
  currently using your subscription…") seguido de "What's contributing to your usage?", sem a linha "Current
  week" (o log só guardou o começo da saída). A leitura da outra conta, segundos antes, veio completa. A causa não é conhecida. O texto
  é do CLI, e não do modelo, por isso não arma o disjuntor; antes disso, armou e parou as duas contas por seis dias.

## `rate_limits` da statusline

Visto em 21/11/2026, no Claude Code 2.1.330.

- O JSON que o comando de statusline recebe traz `rate_limits.five_hour` e `rate_limits.seven_day`, cada um com
  `used_percentage` e `resets_at` (segundos desde 1970). No Ultra, `five_hour` não vem.
- Ele não traz a conta. O `resets_at` semanal veio igual ao reset do `accounts.json`, e é por ele que as barras do herdr
  atribuem a leitura.
- A sessão repete o último valor a cada redesenho, mesmo parada. A data de uma gravação só diz quando o valor foi lido
  se o comando gravar apenas quando ele muda.
- Quando a janela de 5h vence, `five_hour` some do JSON da sessão parada, e o arquivo é regravado com o `seven_day` antigo
  (visto em 24/11/2026: um arquivo de 14:50 dizia 0% e o de outra sessão, 14:54, 10%). Nem gravando só na mudança a data
  vale como hora da leitura semanal. Visto de novo em 04/12/2026: às 20:30 o `five_hour` sumiu e o arquivo foi regravado
  com a semana em 85%, sendo que o probe das 20:29 já lia 87%. É a única regravação de valor antigo que se viu: com o
  `five_hour` no arquivo, a gravação veio de uma resposta, e a data é a da leitura.

## Reset do limite no meio da janela

Visto em 05/12/2026, numa conta Max.

- A Anthropic zerou o limite sem mudar o fim da janela semanal: o probe leu 100% às 16:50 e 1% às 17:05, os dois com
  reset em "Dec 9, 3am". O `resets_at` semanal da statusline também ficou o mesmo, e as sessões abertas passaram a
  repassar 0–1%.
- A janela de 5h zerou junto (37% → 5%) e ganhou um reset novo. Nela, o reset novo separa a janela de antes da de depois.
  Na semanal, nada separa: só a queda do %.
- As sessões que pararam antes do reset continuam com o % de antes no arquivo (uma de 11:34 seguiu em 92%). Isso não
  foi visto, mas decorre da regravação acima: no primeiro redesenho depois que a janela de 5h de uma sessão dessas vence,
  o arquivo dela ganha data de depois do reset com o % de antes. Sessão fechada não redesenha, e o arquivo fica como
  estava (o de 11:34, com a janela de 5h vencendo às 14:20, seguia sem regravação às 17:40).
- Já tinha acontecido em 10/2026, numa conta no Max 5x: o Desktop leu 95% numa sexta às 18:22 e 41% no domingo às 13:26,
  sem nenhuma leitura no meio. Nessa lacuna a conta gastou ~72 milhões de tokens de assinatura, uns 46 a 51 pontos na
  taxa da própria semana, e a taxa ficou a mesma antes e depois (o limite não mudou). Somado aos 95, isso passa de 100%,
  então o % zerou no meio e os 41 foram gastos depois. Até então o serviço tratava a queda como ajuste para baixo e
  somava 0.
- As duas quedas grandes vistas até 05/12/2026 foram reset. Por isso o % oficial conta como reset a queda de
  `pct.minDropToRebase` pontos ou mais, menos a da redefinição do Fable (abaixo), em que o % cai sem zerar.
- Na troca de plano o % também zerou nas duas vistas: Max 5x → Max 20x em 10/2026 (100% → 0) e Pro → Max em 11/2026
  (27% → 0). A troca cadastrada no `accounts.json` é tratada antes da queda, com a leitura no plano novo. Sem cadastro,
  a queda conta como reset: o número sai igual e só o nome do plano fica errado. Uma troca em que o % caísse na
  proporção do limite novo, sem zerar (60% do 5x virando 15% do 20x), contaria os 15 duas vezes; isso nunca se viu.

## Redefinição do Fable

Vista em 08/12/2026, numa conta Max à 01:10 e numa Ultra às 11:13.

- A tela "O limite é redefinido" da conta lista as redefinições disponíveis. A do Fable diz:
  "Recarrega sua cota do Fable e devolve ao seu limite semanal o que o Fable usou. Não redefine todo o uso da sua
  semana." A outra que aparecia era a "Redefinição por novo modelo", com validade própria.
- Ao usar a do Fable, a barra semanal do Fable zerou e o % geral caiu só a parte do Fable, sem mudar o fim da janela:
  - **Ultra:** o probe leu 68% (Fable 97%) às 10:58, o Desktop 70% às 11:10 e o probe 20% (Fable 0%) às 11:13.
  - **Max:** o probe leu 99% (Fable 98%) às 00:55 e 52% (Fable 0%) à 01:10.
- **1 ponto da barra do Fable vale 0,5 ponto do % geral**, nos dois planos (ajuste das leituras do probe na semana de
  07/12/2026: 0,499 nas duas contas). A cota semanal do Fable é metade do limite geral, e a devolução é metade do que a
  barra do Fable marcava: 97% no Ultra devolveram 50 pontos, 98% no Max devolveram 47.
- Só o `/usage` traz a barra do Fable ("Current week (Fable)"), então só a leitura do probe diz se a queda foi
  redefinição do Fable. O Desktop e a statusline só veem o % geral cair.
- O reset do limite inteiro também zera a barra do Fable. O que separa os dois é o tamanho da queda: a devolução nunca
  derruba o % geral mais do que a barra do Fable caiu.
- **Peso do Fable no limite.** Na mesma semana, um token do Fable 5.2 gastou do limite geral entre 3,3 e 4,1 vezes o
  que gastou um do Opus 5.5, conforme a conta e o trecho ajustado, contando a leitura de cache com o `w` da assinatura.
  Na API o preço de lista dele é 2 vezes o do Opus (US$ 8 e US$ 40 por milhão, contra 4 e 20), com a leitura de cache
  no mesmo preço.

## `codex app-server`

Visto em 21/11/2026, no Codex 0.166.0. O app-server é experimental; o formato pode mudar.

- Protocolo: uma mensagem JSON por linha no stdin e no stdout. A sequência é `initialize`, `initialized` e
  `account/rateLimits/read`, sem abrir conversa e sem chamar modelo. Respondeu em cerca de 1,2 s.
- A resposta traz `rateLimits` e `rateLimitsByLimitId.codex`, com `primary` (300 min) e `secondary` (10080 min), cada
  um com `usedPercent`, `windowDurationMins` e `resetsAt` (segundos). Traz também o id da conta, que não sai do leitor.
- O `codex` do npm é um `.cmd`, que não roda em spawn sem shell. Por isso `CODEX_EXE` aponta para o `codex.exe` do pacote
  `@openai/codex-win32-x64`.
- Os logs em `sessions/AAAA/MM/DD/*.jsonl` têm o mesmo dado em snake_case (`payload.rate_limits`), mas só da última
  resposta de modelo: com o Codex parado, ficam atrás do app-server (visto 14% no log contra 16% no app-server).

## `stats-cache.json` do CLI

Visto em 27/10/2026.

- Só o `/stats` **interativo** regrava esse arquivo. O `claude -p "/stats"` não regrava (testado com o cache atrasado
  de propósito). O serviço não tem como forçar a atualização, então o arquivo pode estar dias atrás dos transcripts.

## Transcripts

- O Claude Code apaga os transcripts mais velhos que `cleanupPeriodDays` (configuração dele, padrão de 30 dias). O
  banco do serviço guarda o que já foi importado, então os tokens sobrevivem à limpeza; só se perde o que foi
  apagado antes de ser importado.

## Autenticação nos transcripts

Visto em 17/11/2026.

- A linha `assistant` traz `requestRef`, igual ao `id` da `api-request` que gerou a resposta. A `api-request` diz só se
  o beta OAuth (`oauth-2025-04-20`) estava na requisição; não diz qual chave nem qual organização.
- Uma sessão pode misturar chave e OAuth: `claude -p` com chave retomado no CLI interativo e subagentes são os casos
  vistos. Por isso a classificação é por resposta, e não por sessão.
- Conferência com o Console: num ciclo de crédito inteiro, a soma daqui ficou a US$ 0,03 da do Console, com a
  classificação por resposta. Com a classificação por sessão, a mesma conta dava mais que o dobro.

## Conta nos transcripts

Visto em 30/11/2026, no Claude Code 2.1.332; a linha `credential_org` aparece nos transcripts desde a 2.1.281.

- A linha `attachment` com `attachment.type = "credential_org"` traz o `organizationUuid` da credencial em uso. Vem no
  começo do arquivo, inclusive no de cada subagente, de novo depois de cada compactação e quando a conta muda com a
  sessão aberta, antes da primeira resposta da conta nova. Nenhuma resposta tinha horário anterior ao da linha que a
  precede, e nenhum id repetido em dois arquivos tinha organizações diferentes.
- Quando falta, da 2.1.281 em diante: sessão em chave de API, que não a grava enquanto está na chave, e o subagente fork
  com a linha `fork-context-ref` (11 arquivos, da 2.1.282 à 2.1.314; os forks sem essa linha a têm). De 03/11 a
  30/11/2026 ela não faltou em nenhum arquivo.
- Sessão aberta durante uma troca do claude-swap passa a usar a conta nova e grava outra `credential_org`. Sessão
  retomada na outra pasta (`claude-side --resume`) também.
- A linha `session-owner` (com `accountUuid` e `organizationUuid`) não serve para isso: é a conta de quem criou a sessão e
  continua a mesma depois que ela muda de conta.

## Janelas da side e a statusline

Visto em 30/11/2026, no Claude Code 2.1.332.

- A statusline não roda enquanto a sessão só espera um subagente. O comando que grava as janelas de `side-sessions`
  abre uma nova depois de 10 min sem rodar, e as respostas dos subagentes que trabalharam nesse intervalo ficam fora de
  qualquer janela. As respostas da própria sessão não: nelas a statusline roda.
- A janela não diz se a sessão saiu da side no buraco, então emendar duas janelas não é seguro: uma sessão retomada na
  principal no meio do caminho seria contada na side. Pelo mesmo motivo, a folga de 2 min das pontas pega respostas da
  principal quando a sessão acabou de ser retomada na side.
- Por isso a conta da resposta sai da `credential_org`, e a janela vale só para a resposta que não a tem.

## Console e crédito de API

Visto em 17/11/2026.

- O Console mostra as datas em UTC, e o ciclo do crédito segue essas datas.
- O crédito mensal renova no dia em que a organização foi vinculada, todo mês. Na conta vista, o próximo
  crédito era no mesmo dia do mês seguinte ao da vinculação. O Console não mostra a hora da renovação; o `accounts.json` usa 00:00 UTC.
- Quando o crédito acaba, a API recusa a requisição e o Claude Code mostra "Credit balance is too low". A última
  requisição aceita pode passar um pouco do crédito, e o Console mostra o excesso como saldo devedor de centavos.

## Histórico de % do Claude Desktop

Visto em 27/10/2026.

- O Desktop só grava amostra no `plan-usage-history.json` (a cada 5–15 min) quando a bandeja foi aberta há pouco, e
  guarda cerca de 30 dias. Não existe cópia mais antiga em lugar nenhum.
- É por isso que o probe próprio existe e que o banco é o único histórico de % que dura. Com o serviço parado por
  mais de uns 30 dias, as leituras do intervalo se perdem.

## Planos e tier

Visto em 31/10/2026, quando o Max 20x passou a se chamar Ultra.

- O Ultra é o Max 20x com outro nome, não um plano novo: o % semanal não zerou na mudança, e a taxa do % estimado das
  semanas do 20x e das do Ultra deu a mesma, uns 3 milhões de tokens por ponto. No Max 5x a mesma medida dá 1,6 milhão,
  então, no limite semanal e nas contas medidas aqui, o Ultra rende perto do dobro do Max.
  Por isso o `accounts.json` tem uma entrada só, Ultra, desde a contratação do 20x.
- O Max 5x também mudou de nome: virou só Max. A conta que entrou no Max em 06/11/2026 já veio com o nome novo, e a
  taxa dela bate com a das semanas do 5x (1,65 contra 1,58 milhão de tokens por ponto). No `accounts.json`, o período
  do 5x se chama Max.
- O tier também não mudou: o Ultra reporta `default_claude_max_20x` como `organizationRateLimitTier`. Por isso o
  `tier` do Ultra no `accounts.json` é esse (não é erro de digitação no `accounts.example.json`).
- O Ultra não tem limite de 5h: a linha "Current session" some do `/usage` e o `fh` do Desktop vem nulo. A sessão de
  5h some do topo nessas contas.

## Contas e o claude-swap

- **Por que a conta fora de uso só tem leitura do % pela segunda pasta.** Ler o % dela a partir do login que o
  claude-swap guardou exigiria usar ou renovar o refresh token por fora do Claude Code, e isso derruba esse login. Por
  isso o serviço nunca toca no que está guardado: a leitura roda `claude -p /usage` com `CLAUDE_CONFIG_DIR` na
  segunda pasta (`CLAUDE_SIDE_DIR`), onde a conta está logada de verdade. Sem essa pasta logada, não há probe da conta.
- **Mesma conta ou mesma chave nas duas pastas.** O refresh token rotaciona: renovar numa pasta mata a cópia da outra.
  Nesse caso a leitura da side é pulada, sem iniciar processo.
- **A detecção de conta só lê arquivo** e nunca chama o `claude` (`src/accountSync.js`).
- **Por que não há polling da conta ativa.** A troca é rara, mais ou menos semanal, e o claude-swap a registra com
  horário exato no `history.jsonl`. Só a troca feita por fora dele (`/login`) depende da conferência que roda a cada
  importação.
