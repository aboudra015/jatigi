# Keycloak de démonstration pour Jatigi (Render). Le realm est importé au premier démarrage ;
# mots de passe et adresse de l'interface viennent de l'environnement (JATIGI_DEMO_PASSWORD, JATIGI_WEB_URL).
FROM quay.io/keycloak/keycloak:26.4.0 AS build
ENV KC_DB=postgres KC_HEALTH_ENABLED=true KC_CACHE=local
RUN /opt/keycloak/bin/kc.sh build

FROM quay.io/keycloak/keycloak:26.4.0
COPY --from=build /opt/keycloak/ /opt/keycloak/
COPY jatigi-realm.json /opt/keycloak/data/import/jatigi-realm.json
COPY render-start.sh /opt/keycloak/render-start.sh
# Petite instance (512 Mo) : options JVM resserrées, mesurées à ~390 Mo après import du realm et connexion.
# Remplacent toutes les options par défaut de kc.sh (les --add-opens restent ajoutés par le script).
ENV JAVA_OPTS="-Xms64m -Xmx224m -XX:MaxMetaspaceSize=160m -XX:ReservedCodeCacheSize=48m -XX:TieredStopAtLevel=1 -Xss512k -XX:MaxDirectMemorySize=32m -XX:+UseSerialGC -XX:+ExitOnOutOfMemoryError -Dfile.encoding=UTF-8 -Djava.security.egd=file:/dev/urandom" \
    KC_HTTP_ENABLED=true KC_PROXY_HEADERS=xforwarded KC_DB_SCHEMA=keycloak KC_CACHE=local
ENTRYPOINT ["/bin/sh", "/opt/keycloak/render-start.sh"]
