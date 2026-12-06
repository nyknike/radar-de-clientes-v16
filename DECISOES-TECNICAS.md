# Decisões técnicas — V21.13.0

- Base de código: V21.12.0, confirmada pelo usuário como funcional.
- Compatibilidade: manter Node.js/ES Modules, Express e configuração Render existentes.
- Persistência: manter Supabase e SQL atuais sem migração nesta versão.
- IA: manter OpenRouter no servidor e o formato estruturado já usado pelo gerador.
- Segurança: não expor tokens, não executar código retornado pela IA.
- Evolução: implementar em etapas pequenas, com testes e revisão de regressões.
- Produção: qualquer deploy exige autorização explícita do usuário.
