# Keycloak de démonstration pour Jatigi (Render). Le realm est importé au premier démarrage ;
# mots de passe et adresse de l'interface viennent de l'environnement (JATIGI_DEMO_PASSWORD, JATIGI_WEB_URL).
FROM quay.io/keycloak/keycloak:26.4.0 AS build
ENV KC_DB=postgres KC_HEALTH_ENABLED=true KC_CACHE=local
RUN /opt/keycloak/bin/kc.sh build

FROM quay.io/keycloak/keycloak:26.4.0
COPY --from=build /opt/keycloak/ /opt/keycloak/
COPY jatigi-realm.json /opt/keycloak/data/import/jatigi-realm.json
COPY render-start.sh /opt/keycloak/render-start.sh
# Petite instance (512 Mo) : tas limité à 65 % de la mémoire.
ENV JAVA_OPTS_KC_HEAP="-XX:InitialRAMPercentage=20 -XX:MaxRAMPercentage=65" \
    KC_HTTP_ENABLED=true KC_PROXY_HEADERS=xforwarded KC_DB_SCHEMA=keycloak
ENTRYPOINT ["/bin/sh", "/opt/keycloak/render-start.sh"]
