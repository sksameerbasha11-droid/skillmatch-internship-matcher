package com.skillmatch;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Instant;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;

public final class SkillMatchServer {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final int MAX_REQUEST_BYTES = 5 * 1024 * 1024;
    private static final Path ROOT = Path.of("").toAbsolutePath().normalize();
    private static final Path FRONTEND = ROOT.resolve("frontend");
    private static final Path DATABASE = ROOT.resolve("database").resolve("skillmatch.db");
    private static final String JDBC_URL = "jdbc:sqlite:" + DATABASE;

    private SkillMatchServer() {}

    public static void main(String[] args) throws IOException, SQLException {
        if (!Files.isRegularFile(FRONTEND.resolve("index.html"))) {
            throw new IllegalStateException("Start SkillMatch from the project root (frontend/index.html was not found).");
        }
        Files.createDirectories(DATABASE.getParent());
        initializeDatabase();

        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 8080), 0);
        server.createContext("/", SkillMatchServer::handle);
        server.setExecutor(Executors.newFixedThreadPool(Math.max(4, Runtime.getRuntime().availableProcessors())));
        server.start();
        System.out.println("SkillMatch is running at http://localhost:8080");
        System.out.println("SQLite database: " + DATABASE);
    }

    private static void handle(HttpExchange exchange) throws IOException {
        try {
            String path = exchange.getRequestURI().getPath();
            if (path.startsWith("/api/")) {
                handleApi(exchange, path);
            } else {
                serveFrontend(exchange, path);
            }
        } catch (IllegalArgumentException exception) {
            sendError(exchange, 400, exception.getMessage());
        } catch (JsonProcessingException exception) {
            sendError(exchange, 400, "Request body must contain valid JSON.");
        } catch (SQLException exception) {
            exception.printStackTrace(System.err);
            sendError(exchange, 500, "The database could not complete the request.");
        } catch (Exception exception) {
            exception.printStackTrace(System.err);
            sendError(exchange, 500, "The server could not complete the request.");
        } finally {
            exchange.close();
        }
    }

    private static void handleApi(HttpExchange exchange, String path) throws IOException, SQLException {
        String method = exchange.getRequestMethod();
        if ("/api/auth/login".equals(path) && "POST".equals(method)) {
            JsonNode credentials = readJson(exchange);
            String role = text(credentials, "role", "student");
            if (!"student".equals(role) && !"admin".equals(role)) {
                sendError(exchange, 400, "Role must be student or admin.");
                return;
            }
            String fallbackName = "admin".equals(role) ? "SkillMatch Admin" : "Student";
            String fallbackEmail = "admin".equals(role) ? "admin@skillmatch.demo" : "student@skillmatch.demo";
            ObjectNode user = JSON.createObjectNode();
            user.put("name", text(credentials, "name", fallbackName));
            user.put("email", text(credentials, "email", fallbackEmail));
            user.put("role", role);
            sendJson(exchange, 200, user);
            return;
        }

        if ("/api/auth/logout".equals(path) && "POST".equals(method)) {
            ObjectNode response = JSON.createObjectNode();
            response.put("success", true);
            sendJson(exchange, 200, response);
            return;
        }

        if ("/api/state".equals(path) && "GET".equals(method)) {
            sendJson(exchange, 200, readState());
            return;
        }

        if ("/api/state".equals(path) && "PUT".equals(method)) {
            String role = exchange.getRequestHeaders().getFirst("X-User-Role");
            if (!"student".equals(role) && !"admin".equals(role)) {
                sendError(exchange, 401, "Sign in before saving application data.");
                return;
            }
            JsonNode state = readJson(exchange);
            if (!state.isObject()) {
                sendError(exchange, 400, "Application data must be a JSON object.");
                return;
            }
            validateState(state);
            writeState(state);
            exchange.sendResponseHeaders(204, -1);
            return;
        }

        sendError(exchange, 404, "API endpoint not found.");
    }

    private static JsonNode readJson(HttpExchange exchange) throws IOException {
        byte[] body = exchange.getRequestBody().readNBytes(MAX_REQUEST_BYTES + 1);
        if (body.length > MAX_REQUEST_BYTES) {
            throw new IllegalArgumentException("Request body exceeds the 5 MB limit.");
        }
        if (body.length == 0) {
            throw new IllegalArgumentException("A JSON request body is required.");
        }
        return JSON.readTree(body);
    }

    private static String text(JsonNode node, String field, String fallback) {
        JsonNode value = node.get(field);
        if (value == null || value.isNull()) {
            return fallback;
        }
        String text = value.asText().trim();
        return text.isEmpty() ? fallback : text;
    }

    private static void validateState(JsonNode state) {
        requireArray(state, "internships");
        requireArray(state, "results");
        requireArray(state, "saved");
        requireArray(state, "applications");
        if (!state.path("profiles").isObject()) {
            throw new IllegalArgumentException("Application profiles must be an object.");
        }
        JsonNode questions = state.path("questions");
        if (!questions.path("quiz").isArray() || !questions.path("tests").isObject()) {
            throw new IllegalArgumentException("Quiz and test questions must be supplied as arrays.");
        }
        if (!state.path("testTimeLimits").isObject()) {
            throw new IllegalArgumentException("Test time limits must be supplied as an object.");
        }
        validateQuestions(questions.path("quiz"), false);
        for (String subject : List.of("Coding", "Aptitude", "Domain")) {
            JsonNode testQuestions = questions.path("tests").path(subject);
            JsonNode timeLimit = state.path("testTimeLimits").path(subject);
            if (!testQuestions.isArray()) {
                throw new IllegalArgumentException("Each mock test must have a question array.");
            }
            if (!timeLimit.isIntegralNumber() || timeLimit.asInt() < 1 || timeLimit.asInt() > 60) {
                throw new IllegalArgumentException("Test time limits must be between 1 and 60 minutes.");
            }
            validateQuestions(testQuestions, true);
        }
        for (JsonNode internship : state.path("internships")) {
            if (text(internship, "id", "").isEmpty()
                    || text(internship, "company", "").isEmpty()
                    || text(internship, "role", "").isEmpty()
                    || !internship.path("skills").isArray()) {
                throw new IllegalArgumentException("Each internship needs an id, company, role, and skills list.");
            }
            String applyType = text(internship, "applyType", "");
            if (!"in-app".equals(applyType) && !"external".equals(applyType)) {
                throw new IllegalArgumentException("Internship apply type must be in-app or external.");
            }
            if ("external".equals(applyType) && text(internship, "externalUrl", "").isEmpty()) {
                throw new IllegalArgumentException("External internships need an apply URL.");
            }
            if ("external".equals(applyType)) {
                URI applyUri;
                try {
                    applyUri = URI.create(text(internship, "externalUrl", ""));
                } catch (IllegalArgumentException exception) {
                    throw new IllegalArgumentException("External apply URLs must be valid HTTP or HTTPS links.");
                }
                String scheme = applyUri.getScheme();
                if (scheme == null || (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme))
                        || applyUri.getHost() == null) {
                    throw new IllegalArgumentException("External apply URLs must be valid HTTP or HTTPS links.");
                }
            }
        }
        for (JsonNode item : state.path("results")) {
            if (!item.path("score").isIntegralNumber() || item.path("score").asInt() < 0 || item.path("score").asInt() > 100) {
                throw new IllegalArgumentException("Test scores must be whole numbers from 0 to 100.");
            }
        }
        for (JsonNode item : state.path("saved")) {
            if (text(item, "email", "").isEmpty() || text(item, "internshipId", "").isEmpty()) {
                throw new IllegalArgumentException("Saved internships need a student email and internship id.");
            }
        }
        for (JsonNode application : state.path("applications")) {
            if (text(application, "id", "").isEmpty() || text(application, "internshipId", "").isEmpty()) {
                throw new IllegalArgumentException("Each application needs an id and internship id.");
            }
            String status = text(application, "status", "");
            if (!List.of("Applied", "In Review", "Accepted", "Rejected").contains(status)) {
                throw new IllegalArgumentException("Application status must be Applied, In Review, Accepted, or Rejected.");
            }
        }
    }

    private static void validateQuestions(JsonNode questions, boolean tests) {
        for (JsonNode question : questions) {
            JsonNode options = question.path("options");
            if (text(question, "question", "").isEmpty() || !options.isArray() || options.size() < 2) {
                throw new IllegalArgumentException("Each question needs text and at least two answer options.");
            }
            if (tests && (!question.path("answer").isIntegralNumber()
                    || question.path("answer").asInt() < 0
                    || question.path("answer").asInt() >= options.size())) {
                throw new IllegalArgumentException("Each mock test question needs a valid correct answer.");
            }
        }
    }

    private static void requireArray(JsonNode state, String field) {
        if (!state.path(field).isArray()) {
            throw new IllegalArgumentException(field + " must be supplied as an array.");
        }
    }

    private static JsonNode readState() throws SQLException, IOException {
        try (Connection connection = openConnection();
             PreparedStatement statement = connection.prepareStatement("SELECT data_json FROM app_state WHERE id = 1");
             ResultSet result = statement.executeQuery()) {
            if (!result.next()) {
                return JSON.createObjectNode();
            }
            return JSON.readTree(result.getString("data_json"));
        }
    }

    private static synchronized void writeState(JsonNode state) throws SQLException, IOException {
        String serialized = JSON.writeValueAsString(state);
        try (Connection connection = openConnection()) {
            connection.setAutoCommit(false);
            try {
                try (PreparedStatement statement = connection.prepareStatement(
                        "INSERT INTO app_state(id, data_json, updated_at) VALUES(1, ?, ?) " +
                                "ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at")) {
                    statement.setString(1, serialized);
                    statement.setString(2, Instant.now().toString());
                    statement.executeUpdate();
                }
                syncInternships(connection, state.path("internships"));
                syncProfiles(connection, state.path("profiles"));
                syncTestResults(connection, state.path("results"));
                syncSavedInternships(connection, state.path("saved"));
                syncApplications(connection, state.path("applications"));
                syncQuestions(connection, state.path("questions"));
                connection.commit();
            } catch (Exception exception) {
                connection.rollback();
                if (exception instanceof SQLException sqlException) {
                    throw sqlException;
                }
                if (exception instanceof IOException ioException) {
                    throw ioException;
                }
                throw new SQLException("Could not update normalized database records.", exception);
            }
        }
    }

    private static void syncInternships(Connection connection, JsonNode internships) throws SQLException, IOException {
        try (Statement statement = connection.createStatement()) {
            statement.executeUpdate("DELETE FROM internships");
        }
        try (PreparedStatement statement = connection.prepareStatement(
                "INSERT INTO internships(id, company, role, required_skills, location, description, apply_type, external_url) VALUES(?, ?, ?, ?, ?, ?, ?, ?)")) {
            for (JsonNode item : iterable(internships)) {
                statement.setString(1, text(item, "id", ""));
                statement.setString(2, text(item, "company", ""));
                statement.setString(3, text(item, "role", ""));
                statement.setString(4, JSON.writeValueAsString(item.path("skills")));
                statement.setString(5, text(item, "location", ""));
                statement.setString(6, text(item, "description", ""));
                statement.setString(7, text(item, "applyType", "in-app"));
                statement.setString(8, text(item, "externalUrl", ""));
                statement.addBatch();
            }
            statement.executeBatch();
        }
    }

    private static void syncProfiles(Connection connection, JsonNode profiles) throws SQLException, IOException {
        try (Statement statement = connection.createStatement()) {
            statement.executeUpdate("DELETE FROM students");
        }
        try (PreparedStatement statement = connection.prepareStatement(
                "INSERT INTO students(email, name, profile_json) VALUES(?, ?, ?)")) {
            Iterator<Map.Entry<String, JsonNode>> fields = profiles.fields();
            while (fields.hasNext()) {
                Map.Entry<String, JsonNode> entry = fields.next();
                statement.setString(1, entry.getKey());
                statement.setString(2, text(entry.getValue(), "name", ""));
                statement.setString(3, JSON.writeValueAsString(entry.getValue()));
                statement.addBatch();
            }
            statement.executeBatch();
        }
    }

    private static void syncTestResults(Connection connection, JsonNode results) throws SQLException {
        try (Statement statement = connection.createStatement()) {
            statement.executeUpdate("DELETE FROM test_results");
        }
        try (PreparedStatement statement = connection.prepareStatement(
                "INSERT INTO test_results(student_email, subject, score, completed_at) VALUES(?, ?, ?, ?)")) {
            for (JsonNode item : iterable(results)) {
                statement.setString(1, text(item, "email", ""));
                statement.setString(2, text(item, "subject", ""));
                statement.setInt(3, item.path("score").asInt());
                statement.setString(4, text(item, "date", ""));
                statement.addBatch();
            }
            statement.executeBatch();
        }
    }

    private static void syncSavedInternships(Connection connection, JsonNode saved) throws SQLException {
        try (Statement statement = connection.createStatement()) {
            statement.executeUpdate("DELETE FROM saved_internships");
        }
        try (PreparedStatement statement = connection.prepareStatement(
                "INSERT INTO saved_internships(student_email, internship_id, saved_at) VALUES(?, ?, ?)")) {
            for (JsonNode item : iterable(saved)) {
                statement.setString(1, text(item, "email", ""));
                statement.setString(2, text(item, "internshipId", ""));
                statement.setString(3, text(item, "date", ""));
                statement.addBatch();
            }
            statement.executeBatch();
        }
    }

    private static void syncApplications(Connection connection, JsonNode applications) throws SQLException {
        try (Statement statement = connection.createStatement()) {
            statement.executeUpdate("DELETE FROM applications");
        }
        try (PreparedStatement statement = connection.prepareStatement(
                "INSERT INTO applications(id, student_email, internship_id, message, status, submitted_at, is_external) VALUES(?, ?, ?, ?, ?, ?, ?)")) {
            for (JsonNode item : iterable(applications)) {
                statement.setString(1, text(item, "id", ""));
                statement.setString(2, text(item, "email", ""));
                statement.setString(3, text(item, "internshipId", ""));
                statement.setString(4, text(item, "message", ""));
                statement.setString(5, text(item, "status", "Applied"));
                statement.setString(6, text(item, "date", ""));
                statement.setInt(7, item.path("external").asBoolean() ? 1 : 0);
                statement.addBatch();
            }
            statement.executeBatch();
        }
    }

    private static void syncQuestions(Connection connection, JsonNode questionBanks) throws SQLException, IOException {
        try (Statement statement = connection.createStatement()) {
            statement.executeUpdate("DELETE FROM questions");
        }
        try (PreparedStatement statement = connection.prepareStatement(
                "INSERT INTO questions(bank, ordinal, question_json) VALUES(?, ?, ?)")) {
            JsonNode quiz = questionBanks.path("quiz");
            addQuestions(statement, "quiz", quiz);
            JsonNode tests = questionBanks.path("tests");
            Iterator<Map.Entry<String, JsonNode>> banks = tests.fields();
            while (banks.hasNext()) {
                Map.Entry<String, JsonNode> bank = banks.next();
                addQuestions(statement, bank.getKey(), bank.getValue());
            }
            statement.executeBatch();
        }
    }

    private static void addQuestions(PreparedStatement statement, String bank, JsonNode questions) throws SQLException, IOException {
        int ordinal = 0;
        for (JsonNode question : iterable(questions)) {
            statement.setString(1, bank);
            statement.setInt(2, ordinal++);
            statement.setString(3, JSON.writeValueAsString(question));
            statement.addBatch();
        }
    }

    private static Iterable<JsonNode> iterable(JsonNode node) {
        return node != null && node.isArray() ? node::elements : java.util.List.of();
    }

    private static Connection openConnection() throws SQLException {
        Connection connection = DriverManager.getConnection(JDBC_URL);
        try (Statement statement = connection.createStatement()) {
            statement.execute("PRAGMA busy_timeout = 5000");
            statement.execute("PRAGMA foreign_keys = ON");
        }
        return connection;
    }

    private static void initializeDatabase() throws SQLException, IOException {
        try (Connection connection = openConnection();
             Statement statement = connection.createStatement()) {
            statement.execute("PRAGMA journal_mode = WAL");
            statement.execute("CREATE TABLE IF NOT EXISTS app_state (" +
                    "id INTEGER PRIMARY KEY CHECK(id = 1), data_json TEXT NOT NULL, updated_at TEXT NOT NULL)");
            statement.execute("CREATE TABLE IF NOT EXISTS internships (" +
                    "id TEXT PRIMARY KEY, company TEXT NOT NULL, role TEXT NOT NULL, required_skills TEXT NOT NULL, " +
                    "location TEXT NOT NULL, description TEXT NOT NULL, apply_type TEXT NOT NULL, external_url TEXT NOT NULL)");
            statement.execute("CREATE TABLE IF NOT EXISTS students (" +
                    "email TEXT PRIMARY KEY, name TEXT NOT NULL, profile_json TEXT NOT NULL)");
            statement.execute("CREATE TABLE IF NOT EXISTS test_results (" +
                    "id INTEGER PRIMARY KEY AUTOINCREMENT, student_email TEXT NOT NULL, subject TEXT NOT NULL, " +
                    "score INTEGER NOT NULL, completed_at TEXT NOT NULL)");
            statement.execute("CREATE TABLE IF NOT EXISTS saved_internships (" +
                    "student_email TEXT NOT NULL, internship_id TEXT NOT NULL, saved_at TEXT NOT NULL, " +
                    "PRIMARY KEY(student_email, internship_id))");
            statement.execute("CREATE TABLE IF NOT EXISTS applications (" +
                    "id TEXT PRIMARY KEY, student_email TEXT NOT NULL, internship_id TEXT NOT NULL, message TEXT NOT NULL, " +
                    "status TEXT NOT NULL, submitted_at TEXT NOT NULL, is_external INTEGER NOT NULL)");
            statement.execute("CREATE TABLE IF NOT EXISTS questions (" +
                    "bank TEXT NOT NULL, ordinal INTEGER NOT NULL, question_json TEXT NOT NULL, PRIMARY KEY(bank, ordinal))");
        }
        boolean needsSeed;
        try (Connection connection = openConnection();
             PreparedStatement statement = connection.prepareStatement("SELECT 1 FROM app_state WHERE id = 1");
             ResultSet result = statement.executeQuery()) {
            needsSeed = !result.next();
        }
        if (needsSeed) {
            JsonNode seed = JSON.readTree(Files.readAllBytes(ROOT.resolve("database").resolve("seed-state.json")));
            writeState(seed);
        }
    }

    private static void serveFrontend(HttpExchange exchange, String urlPath) throws IOException {
        if (!"GET".equals(exchange.getRequestMethod())) {
            sendError(exchange, 405, "Only GET is supported for frontend files.");
            return;
        }
        String fileName = switch (urlPath) {
            case "/", "/index.html" -> "index.html";
            case "/app.js" -> "app.js";
            case "/auth.js" -> "auth.js";
            case "/api.js" -> "api.js";
            case "/styles.css" -> "styles.css";
            default -> null;
        };
        if (fileName == null) {
            sendError(exchange, 404, "File not found.");
            return;
        }
        Path requested = FRONTEND.resolve(fileName);
        String name = requested.getFileName().toString().toLowerCase();
        String contentType = name.endsWith(".html") ? "text/html; charset=utf-8"
                : name.endsWith(".js") ? "text/javascript; charset=utf-8"
                : name.endsWith(".css") ? "text/css; charset=utf-8"
                : "application/octet-stream";
        exchange.getResponseHeaders().set("Content-Type", contentType);
        exchange.getResponseHeaders().set("X-Content-Type-Options", "nosniff");
        exchange.getResponseHeaders().set("Cache-Control", "no-cache");
        byte[] bytes = Files.readAllBytes(requested);
        exchange.sendResponseHeaders(200, bytes.length);
        exchange.getResponseBody().write(bytes);
    }

    private static void sendJson(HttpExchange exchange, int status, JsonNode body) throws IOException {
        exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        exchange.getResponseHeaders().set("Cache-Control", "no-store");
        byte[] bytes = JSON.writeValueAsBytes(body);
        exchange.sendResponseHeaders(status, bytes.length);
        exchange.getResponseBody().write(bytes);
    }

    private static void sendError(HttpExchange exchange, int status, String message) throws IOException {
        ObjectNode body = JSON.createObjectNode();
        body.put("error", message);
        sendJson(exchange, status, body);
    }
}
