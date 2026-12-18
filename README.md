```
npm install
npm run dev
```

```
open http://localhost:3000
```

## Database indexes

Production connects with `autoIndex` off, so indexes are not built automatically.
Run this against each database (with its `MONGODB_URI` in `.env`) after first setup
and whenever a model's indexes change. It only adds missing indexes; it never drops any.

```
npm run db:indexes
```
