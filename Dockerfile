# Image unique Jatigi : l'API ASP.NET Core (.NET 10) sert aussi l'interface web (même adresse, pas de CORS).
# Le build exécute les tests unitaires puis les tests de contrat HTTP sur un vrai PostgreSQL :
# une régression bloque l'image, donc le déploiement. CONTRACT_TESTS=false pour s'en passer (poste de développement).

FROM node:22-alpine AS web
WORKDIR /web
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci
COPY apps/web/ ./
RUN npm run build

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY apps/api/Jatigi.Api.csproj apps/api/
COPY apps/api/tests/Jatigi.Api.Tests/Jatigi.Api.Tests.csproj apps/api/tests/Jatigi.Api.Tests/
RUN dotnet restore apps/api/tests/Jatigi.Api.Tests/Jatigi.Api.Tests.csproj
COPY apps/api/ apps/api/
RUN dotnet test apps/api/tests/Jatigi.Api.Tests/Jatigi.Api.Tests.csproj -c Release --no-restore \
 && dotnet publish apps/api/Jatigi.Api.csproj -c Release --no-restore -o /out

FROM build AS contract
ARG CONTRACT_TESTS=true
COPY tests/contract/ /src/tests/contract/
RUN if [ "$CONTRACT_TESTS" = "true" ]; then sh /src/tests/contract/run-in-docker.sh; fi && touch /contract-ok

FROM mcr.microsoft.com/dotnet/aspnet:10.0
ENV WEB_DIR=/app/web IMPORT_DIR=/data/imports DOTNET_CLI_TELEMETRY_OPTOUT=1
WORKDIR /app
# Les tests de contrat doivent avoir réussi pour que cette étape soit construite.
COPY --from=contract /contract-ok /tmp/contract-ok
COPY --from=build /out ./
COPY --from=web /web/dist ./web
COPY apps/api/render-start.sh ./
RUN mkdir -p /data/imports && chown app:app /data/imports
USER app
EXPOSE 3000
CMD ["dotnet", "Jatigi.Api.dll"]
