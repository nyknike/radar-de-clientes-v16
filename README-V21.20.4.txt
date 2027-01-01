RADAR V21.20.4 — CONFIABILIDADE DO BACKUP
==========================================

O que é: correção para o snapshot automático não ficar dias atrasado
quando o serviço dorme (plano grátis do Render) e para o atraso nunca
ficar escondido.

O problema (visto de verdade): o snapshot diário só rodava com o
serviço acordado. Ficou parado de 24/12 a 29/12/2026 e, com o banco
parado no plano grátis, o Supabase pausou o projeto em 31/12/2026
(restaurado em 01/01/2027, sem perda de dados).

O que mudou:
1. Snapshot de recuperação (catch-up): o snapshot automático é devido
   quando o dia mudou OU o último tem mais de 24h (ou nunca houve).
   A avaliação acontece na subida, de hora em hora, ao abrir o status
   do backup e em requisições normais — inclusive no /api/health, que
   é o ping de monitoramento que acorda o serviço. Tudo em segundo
   plano: nunca trava pedido, reserva ou a resposta do health.
   Uma execução por vez; se der erro, o erro fica registrado e a
   próxima tentativa só acontece após 1h (backoff), sem loop.
2. Health honesto: /api/health mostra backup.snapshotAgeHours,
   backup.snapshotStale, backup.exportAgeDays e backup.exportStale,
   além das datas. Nenhum segredo ou host do banco é exposto.
3. Alerta na Central: além do alerta de backup baixado (nunca ou 7+
   dias), a Central avisa quando o snapshot automático está atrasado
   (mais de 24h ou nunca feito), com a idade do último.

Limite honesto: código sozinho NÃO impede a pausa do Supabase nem o
sono do Render nos planos grátis. A parte externa continua sendo
monitoramento/acordar regularmente (ping no /api/health gera uso e
dispara o catch-up) ou infra paga. Esta versão garante snapshot em
dia ao acordar e atraso visível — não promete serviço sempre no ar.

Sem SQL novo, sem variável nova obrigatória, sem mudança de design
(style.css idêntico). Ajustes opcionais por variável de ambiente:
RADAR_SNAPSHOT_RETRY_BACKOFF_MS (padrão 3600000),
RADAR_SNAPSHOT_REQUEST_CHECK_MS (padrão 60000) e o já existente
RADAR_BACKUP_DAILY_DELAY_MS (padrão 30000).
