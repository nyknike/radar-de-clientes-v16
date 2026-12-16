RADAR DE CLIENTES — V21.16.0
Fase 3: Sistema de reservas completo

O QUE JÁ EXISTIA (desde versões anteriores)
- Formulário de reserva no site com horários livres, modo por capacidade
  ou por mesas, proteção no Supabase contra duas reservas na mesma
  mesa/horário, cancelamento pelo cliente com token e configuração de
  horários/mesas no painel do estabelecimento.

O QUE ESTA VERSÃO COMPLETA
- REMARCAÇÃO pelo cliente: com o código + token da confirmação, troca
  data, horário, pessoas e mesa no próprio site (aba de reserva) e na
  página pública /site/:id. A troca é transacional: o horário antigo só
  é liberado quando o novo já está garantido; em conflito, a reserva
  original continua valendo. Código e token não mudam.
- REMARCAÇÃO/EDIÇÃO no painel: corrigir nome, contato, pessoas, data,
  horário e mesa de uma reserva confirmada, com a mesma proteção.
- CALENDÁRIO ADMINISTRATIVO do dia no painel: cada horário com suas
  reservas, lugares usados/livres ou mesas livres/ocupadas, lotação e
  bloqueio; bloquear/liberar um horário ou o dia inteiro (reservas já
  confirmadas não são canceladas ao bloquear).
- LIMITES configuráveis por estabelecimento: máximo de pessoas por
  reserva, máximo de reservas por horário, antecedência mínima
  (minutos) e até quantos dias à frente aceita reserva. Valem para
  reserva nova e remarcação, no site e no painel.
- Site gerado: a aba de reserva agora consulta os horários reais
  disponíveis (com lugares/mesas restantes), deixa escolher a mesa e
  mostra código + token na confirmação, além das áreas de remarcar e
  cancelar. Sites já publicados precisam ser republicados.

PASSO A PASSO — SENHOR NIKE (antes de subir)
1. Confira no Supabase se já existem as tabelas radar_booking_slots,
   radar_booking_tables, radar_reservations e a função
   radar_create_reservation (vieram do supabase-setup.sql). As consultas
   de conferência estão no fim de supabase-v21.16.0.sql.
2. Rode supabase-v21.16.0.sql no SQL Editor do Supabase. Ele não apaga
   dados: atualiza radar_create_reservation (parâmetros de limite
   opcionais) e cria radar_reschedule_reservation. Sem rodar esse SQL,
   reserva nova e cancelamento continuam funcionando, mas a
   remarcação responde que ainda não foi ativada no banco.
3. Suba esta versão (GitHub) só com a sua aprovação e confira
   /api/health = V21.16.0.
4. Republique os sites já publicados para ganharem remarcação no site.
5. Teste no ar: cadastrar horário/mesa, reservar, tentar duplicar a
   mesma mesa, remarcar, cancelar e conferir a liberação no calendário.

OBSERVAÇÕES
- Nenhuma chave nova é necessária; reservas não usam chave de pagamento.
- Os limites ficam salvos no estado do Radar (radar_state), por site.
- Pagamentos da V21.15.0 não mudaram; a validação com credenciais de
  teste do Mercado Pago continua pendente em separado.
