# Production deploy (Docker)

The VPS runs the API and PostgreSQL as containers. It holds no code: only
`~/Met_Club/deploy/backend/compose.yml` (CI copies it there on every deploy),
its `.env`, and two Docker volumes.

| What | Where |
| --- | --- |
| API image | `ghcr.io/arfan-ahmed-shohag/met-club-backend:sha-<commit>` and `:latest` |
| Database files | volume `met-club-pgdata` |
| Uploaded files | volume `met-club-uploads` (mounted at `/app/uploads`) |
| Secrets | `~/Met_Club/deploy/backend/.env` (template: `deploy/.env.example`) |
| Deployed tags | `~/Met_Club/deploy/backend/deployed-images.log` |
| Backups | `~/Met_Club/backups` (`deploy/backup.sh`, run by cron) |

PostgreSQL is only on the internal `met-club_db` network, shared with the API
container and nothing else, and has no published port: nothing outside the
server and no other container can reach it. To use it by hand, run
`docker compose exec db psql -U metclub metclub`. The API is published on
`127.0.0.1:5000` for nginx.

## How a deploy works

A merge into `main` runs `.github/workflows/deploy.yml`:

1. tests, type check and build;
2. builds the image and smoke-tests it with this compose file and an empty
   database (pull requests stop here);
3. pushes the image to GHCR;
4. copies `compose.yml` to the server, pulls the image and runs
   `docker compose up -d --wait backend`. Compose replaces the old container.
   The new one applies pending Prisma migrations, then starts the API. If it
   doesn't turn healthy, the job puts the previous image back and fails.

The volumes are `external`: compose never creates or deletes them. A new
container, `docker compose down` and even `docker compose down -v` leave
the data alone.

## Never

- `docker volume rm met-club-pgdata` / `met-club-uploads`
- `docker system prune --volumes` or `docker volume prune`

## One-time setup (moving from PM2)

All commands run as `sys-admin` on the server unless marked **sudo**.

1. **sudo**: let `sys-admin` use Docker (this is root-equivalent access),
   then log out and back in:
   `sudo usermod -aG docker sys-admin`
2. Merge the PR. The image is pushed; the deploy job then fails with
   "`.env` is missing". That is expected. It already copied `compose.yml`.
3. Create the `.env`. Keep `TOKEN_SECRET`, `REFRESH_TOKEN_SECRET` and
   `SALT_ROUNDS` from the old `~/Met_Club/backend/.env`, so signed-in users
   stay signed in:
   ```sh
   cd ~/Met_Club/deploy/backend
   install -m 600 /dev/null .env   # then fill it in from deploy/.env.example
   ```
4. Create the volumes and copy the uploaded files (the image's `node` user
   is uid 1000):
   ```sh
   docker volume create met-club-pgdata
   docker volume create met-club-uploads
   docker run --rm -v ~/Met_Club/backend/uploads:/from:ro -v met-club-uploads:/to \
     alpine sh -c 'cp -a /from/. /to/ && chown -R 1000:1000 /to'
   ```
5. Start the database: `docker compose up -d --wait db`
6. Downtime starts. Stop the old API so nothing writes, then dump the old
   database and restore it into the container:
   ```sh
   pm2 stop met-club-server:5000
   mkdir -p ~/Met_Club/backups
   OLD_URL=$(grep '^DATABASE_URL=' ~/Met_Club/backend/.env | cut -d= -f2- | tr -d '"')
   pg_dump --format=custom --no-owner --no-acl "$OLD_URL" > ~/Met_Club/backups/pre-docker.dump
   docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-acl' \
     < ~/Met_Club/backups/pre-docker.dump
   ```
7. In GitHub Actions, re-run the failed deploy job. It starts the API
   container on `127.0.0.1:5000`, where nginx already points. Downtime ends.
8. **sudo**: in `/etc/nginx/sites-available/met_club_backend`, change
   `proxy_pass http://localhost:5000;` to `proxy_pass http://127.0.0.1:5000;`
   (the container listens on IPv4 only), then
   `sudo nginx -t && sudo systemctl reload nginx`.
9. After a week without problems: `pm2 delete met-club-server:5000 && pm2 save`,
   then remove `~/Met_Club/backend`. Stop the host PostgreSQL only if no other
   site uses it.

## Backups

`deploy/backup.sh` (CI copies it to `~/Met_Club/deploy/backup.sh` on every
deploy) writes to `~/Met_Club/backups`, a folder only `sys-admin` can read:

- `backup.sh db`: PostgreSQL dump `db-<date>.dump`, kept 14 days;
- `backup.sh uploads`: the uploads volume as `uploads-<date>.tgz`, kept 5 weeks.

A failed run leaves no partial file. Every run adds a line to
`~/Met_Club/backups/backup.log` (`db ok 40K`, `uploads FAILED`, ...).
`sys-admin`'s crontab runs it (the server clock is UTC; 21:00 UTC is 03:00 in
Bangladesh):

```cron
0 21 * * * $HOME/Met_Club/deploy/backup.sh db >> $HOME/Met_Club/backups/backup.log 2>&1
30 21 * * 5 $HOME/Met_Club/deploy/backup.sh uploads >> $HOME/Met_Club/backups/backup.log 2>&1
```

The backups sit on the same disk as the data, so copy them off the server now
and then, e.g. from a PC: `scp -r sys-admin@<server>:Met_Club/backups .`

Restore the database (replaces what is there):

```sh
cd ~/Met_Club/deploy/backend
docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner' < ~/Met_Club/backups/db-<date>.dump
```

Restore the uploads:

```sh
docker run --rm -v met-club-uploads:/to -v ~/Met_Club/backups:/from:ro alpine:3 \
  sh -c 'tar xzf /from/uploads-<date>.tgz -C /to && chown -R 1000:1000 /to'
```

## Gallery thumbnails

Every gallery upload also gets a small WebP copy, `<name>.thumb.webp`, next
to it in `uploads/gallery`. The Home marquee shows the copy, and the lightbox
shows the original. Photos uploaded before this feature have no copy until
you run the backfill once, after the deploy that adds it:

```sh
cd ~/Met_Club/deploy/backend
docker compose exec backend node api/scripts/backfillGalleryThumbnails.js
```

The backfill prints one line per thumbnail it makes, then
`Gallery thumbnails: <n> created, <n> already present, <n> failed.` It only
adds files and never changes the originals. It skips any photo that already
has its thumbnail, so you can safely run it again. A `failed` line names a
photo whose original file is missing or unreadable. The site then keeps
showing that photo's original image. Until the backfill runs, the site shows
the originals, as it did before.

## Rollback

Pick a tag from `deployed-images.log`:

```sh
cd ~/Met_Club/deploy/backend
IMAGE_TAG=sha-<commit> docker compose up -d --wait backend
```

If GHCR asks for a login, make the package public on GitHub. The repository
is already public and the image holds no secrets. The other option is
`docker login ghcr.io` with a token that has `read:packages`.
