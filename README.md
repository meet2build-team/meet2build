# Meet2Build

Уеб приложение за анализ на работни срещи и преобразуване на обсъдените действия в задачи за Jira.

## Технологии

- Next.js, React, TypeScript
- Tailwind CSS
- PostgreSQL и Supabase
- Groq API за транскрипция и AI анализ
- Jira REST API

## Локално стартиране

Необходим е Node.js 24 и npm.

```bash
npm ci
npm run dev
```

Приложението е достъпно на http://localhost:3000.

### С Docker

Docker е алтернативен начин за стартиране и не е задължителен.

```bash
docker compose run --rm app npm ci
docker compose up
```

## Потвърждение на имейл при регистрация

По подразбиране потвърждението е изключено, за да работят локалната разработка и CI без писма: `POST /api/auth/sign-up` създава сесия веднага. Включва се от `supabase/.env.local` (не се качва в Git):

```bash
cp supabase/.env.example supabase/.env.local
```

| Режим | Редове в `supabase/.env.local` | Къде отиват писмата |
|---|---|---|
| Без потвърждение (по подразбиране) | — | — |
| Потвърждение с Mailpit | `SUPABASE_AUTH_EMAIL_ENABLE_CONFIRMATIONS=true` | http://127.0.0.1:54324 |
| Потвърждение с Brevo | горният ред, `SUPABASE_AUTH_EMAIL_SMTP_ENABLED=true` и `BREVO_*` | реалната пощенска кутия |

След всяка промяна Supabase се рестартира (данните се запазват):

```bash
npx supabase stop && npx supabase start
```

За Brevo: `BREVO_SMTP_LOGIN` и `BREVO_SMTP_KEY` са от Brevo → SMTP & API → SMTP (SMTP ключ, не API ключ), а `BREVO_SENDER_EMAIL` е подател, потвърден в Brevo → Senders. Без собствен домейн писмата често попадат в „Спам“.

Писмото ([supabase/templates/confirmation.html](supabase/templates/confirmation.html)) води към `/auth/confirm`, който потвърждава имейла, влиза в профила и пренасочва към проектите. Линкът важи 1 час и се използва само веднъж; невалиден, изтекъл или вече използван линк води към `/?error=confirmation_failed`. Непотвърден потребител не може да влезе, а съществуващите профили не се засягат.


## Проверки

```bash
npm run lint
npx tsc --noEmit
npm run build
```

При работа с Docker тези команди могат да се изпълнят чрез `docker compose run --rm app`.

Не се качват пароли, API ключове и локални `.env` файлове.