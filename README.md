## Rocket Admin

**Backend test coverage:** [latest report](https://github.com/rocket-admin/rocketadmin/blob/badges/README.md)
(rewritten on every `main` build by the [backend workflow](https://github.com/rocket-admin/rocketadmin/actions/workflows/backend.yml))

![720](https://github.com/rocket-admin/rocketadmin/assets/75169/31f1ac1b-ded0-40b6-984a-e50a3ddc4ee2)

Create admin panel for your service with a few clicks

## Installation

In order to set up a Docker container with the `rocketadmin/rocketadmin` image and configure the required environment variables, follow these steps:

1. Install Docker on your system, if you haven't already. You can find installation instructions for different operating systems on the official Docker website: https://docs.docker.com/get-docker/

2. Pull the `rocketadmin/rocketadmin` image from the Docker Hub:

```bash
docker pull rocketadmin/rocketadmin
# or
podman pull quay.io/rocketadmin/rocketadmin
```

3. Generate a random 64-character string for the JWT_SECRET variable. You can use an online tool like https://randomkeygen.com/ or create it using a script in your preferred programming language.

4. Now, you're ready to run the Docker container. Use the `docker run` command with the `-e` flag to set each environment variable. Replace `<variable_value>` with your actual values for each variable:

```bash
docker run -d \
  -e DATABASE_URL=postgresql://username:password@host/database \
  -e JWT_SECRET=<jwt_secret> \
  -e PRIVATE_KEY=<private_key> \
  -e TEMPORARY_JWT_SECRET=<temporary_jwt_secret>
  -e APP_DOMAIN_ADDRESS=https://rocketadmin.yourcompany.internal
  -e OPENAI_API_KEY=<openai_api_key>
  -p 8080:8080 \
  --name rocketadmin \
  rocketadmin/rocketadmin
```

5. Your `rocketadmin/rocketadmin` container should now be running and accessible on port 8080 of your host system. You can verify that the container is running by executing:

## Enviroment variables

The provided Docker command example includes several environment variables. Here's a documentation outline for each of these variables:

1. **PGLITE_FOLDER_PATH** or **DATABASE_URL**: This environment variable is used to set the internal rocketadmin database connection string. The DATABASE_URL format is `postgresql://username:password@host/database[?ssl_mode=require]`, where:

   - `username`: Your database username.
   - `password`: Your database password.
   - `host`: The hostname or IP address of your database server.
   - `database`: The specific database name to connect to.
   - `?ssl_mode=require` (optional): Connect to the database using TLS

   `PGLITE_FOLDER_PATH` keeps the internal database in an embedded PGlite (Postgres in WebAssembly) data directory. Each PGlite release can use a new Postgres major version. At start, RocketAdmin reads `PG_VERSION` in the data directory. When the data comes from an older supported major version, RocketAdmin dumps it with the old engine and restores it into the current engine before it opens the database. The old files stay in `<PGLITE_FOLDER_PATH>/.pglite-backup-pg<version>-<time>/`. You can delete that directory after you make sure that the instance works. If the upgrade fails, the process stops and the data directory does not change.

2. **JWT_SECRET**: This variable is used for setting the JSON Web Token (JWT) secret. It's a key used for signing and verifying JWT tokens. This should be a secure, random string at least 64 characters long.

3. **PRIVATE_KEY**: This environment variable is used to set a private key. It's used for encryption of the database credentials. The key should be kept confidential and not shared publicly. This also should be a secure, random string at least 64 characters long.

4. **TEMPORARY_JWT_SECRET**: Similar to `JWT_SECRET`, this is also used for JWT token operations. It may be used as a secondary key for temporary tokens or during token rotation processes.

5. **APP_DOMAIN_ADDRESS** (optional): This sets the domain address of your application. The format is a URL, such as `https://rocketadmin.yourcompany.internal`. This address is used for internal links or email messages.

6. **ROCKETADMIN_COOKIE_DOMAIN** (optional): The `Domain` attribute of the session cookie, as a comma-separated list of registrable domains, for example `rocketadmin.com,sitenova.com`. The first entry that equals the request hostname, or that is a parent domain of it, becomes the cookie domain. Leave it unset for a single host. In a SaaS deployment the SaaS service must carry the same value.
7. **EMAIL_CONFIG_STRING**: Settings for connecting to an SMTP server for email sending in an application. It follows the format `smtps://username:password@smtp.example.com/?pool=true`, where smtps:// indicates a secure SMTP connection using SSL/TLS encryption. username and password are the credentials for the SMTP server, smtp.example.com is the server address, and the pool=true query parameter enables connection pooling for efficient management of multiple email transmissions. More information about the parameters you can find in the nodemailer npm module documentation. Use `smtp://` with port 587 (STARTTLS), e.g. `smtp://user:pass@email-smtp.us-east-1.amazonaws.com:587`. If no SMTP server is configured, no emails are sent: invitation and confirmation links are printed to the backend logs instead (search for `Invitation link:`), and so are send failures.
8. **EMAIL_FROM** (optional, but required by most SMTP providers): The sender address. It must be an address your SMTP server is allowed to send from (for Amazon SES — a verified identity); the default Rocketadmin support address will be rejected.

9. **TRUSTED_AUTH_HEADER** (optional, self-hosted only): The name of a request header that carries the email of a user that a trusted reverse proxy signed in, for example `Tailscale-User-Login` for [Tailscale Serve](https://tailscale.com/kb/1312/serve). When it is set, the web app exchanges that header for a normal session when it starts without one, so users skip the login form. By default, only existing RocketAdmin users can sign in this way. Invite each user with the email that the proxy sends. The user must accept the invitation link one time. Users with two-factor authentication and suspended users must use the login form.

   - **TRUSTED_AUTH_AUTO_CREATE_USERS** (optional, `true` or `false`, default `false`): When `true`, a header sign-in with an unknown email creates the user. The new user joins the company of the instance with the `USER` role and no groups. The user sees no connections until an administrator adds the user to a group. When the instance has no users yet, the first user becomes the administrator. Auto-creation is refused when the instance has more than one company.
   - **TRUSTED_AUTH_PROXY_SECRET** (optional): When set, header sign-in also requires the `X-RocketAdmin-Proxy-Secret` request header with this value. Use it with a proxy that can add a request header, for example nginx (`proxy_set_header X-RocketAdmin-Proxy-Secret <value>;`), Caddy or Traefik. If your proxy cannot add a header, as with a plain `tailscale serve` setup, rely on the port binding below.

   **Security:** In the Docker image in self-hosted mode, the API server on port 3000 listens only on `127.0.0.1`. All requests must go through nginx on port 8080, so publish only port 8080. Set `BACKEND_LISTEN_HOST` to change this address. RocketAdmin trusts the email header. Enable it only when every request goes through the proxy, and the proxy removes the header from client requests before it adds its own value. Do not publish the container port on an interface that other clients can reach. Example with Tailscale Serve on the Docker host: run the container with `-p 127.0.0.1:8080:8080 -e TRUSTED_AUTH_HEADER=Tailscale-User-Login`, then `tailscale serve --bg 8080`. With auto-creation on, everyone who can reach the proxy gets an account, so limit access at the proxy (for example, with Tailscale ACLs).

10. **OPENAI_API_KEY** (optional): This API key is used to authenticate requests to the OpenAI service. It allows the application to access OpenAI's language models and other AI functionalities. You can obtain this key by signing up for an API key on the OpenAI website. If this key is not provided, any features relying on OpenAI services will be disabled.

Each of these environment variables plays a crucial role in the configuration and security of the RocketAdmin application. It's important to ensure that sensitive information like `JWT_SECRET`, `PRIVATE_KEY`, and `TEMPORARY_JWT_SECRET` are kept secure and are not exposed in publicly accessible areas of your code or repositories. Additionally, the `DATABASE_URL` should be set correctly to ensure that the application can successfully connect to your database.

To add instructions for installing RocketAdmin using Helm to the README, you can include the following section:

## Helm Installation

You can install RocketAdmin using Helm by following these steps:

1. **Add RocketAdmin Helm Repository:**

   ```sh
   helm repo add rocketadmin https://charts.rocketadmin.com/
   helm repo update
   ```

2. **Install RocketAdmin:**

   ```sh
   helm install my-rocketadmin rocketadmin/rocketadmin
   ```

   Replace `my-rocketadmin` with your desired release name.

3. **Configure Values:**

   You can customize the installation by creating a `values.yaml` file and specifying your configurations. Then install with:

   ```sh
   helm install my-rocketadmin -f values.yaml rocketadmin/rocketadmin
   ```

For more details, refer to the [Rocketadmin Charts repository](https://artifacthub.io/packages/helm/rocketadmin/rocketadmin).

---

This section provides clear and concise instructions for installing RocketAdmin using Helm, suitable for inclusion in the README file.

## Usage

1. After installation, open RocketAdmin in your browser at `http://localhost:8080`. You will be redirected to the setup page.
2. On the setup page, create your admin account by entering your email and password.
3. After completing the setup, sign in with your new credentials.
