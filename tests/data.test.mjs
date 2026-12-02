import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const H = await load("/shared/hardchecks.ts");
const D = await load("/shared/data.ts");
const S = await load("/shared/safety.ts");
const SH = await load("/server/hardchecks.ts");
const SW = await load("/server/safety-wire.ts");
const P = await load("/server/pr.ts");
const { ES_DATA } = await load("/client/i18n/data.ts");
const { dataOut } = await load("/shared/data-contracts.ts");
const { hardChecksOut } = await load("/shared/review-contracts.ts");

// The fake credentials are assembled at run time, so this file carries no line a secret scanner would stop on.
const j = (...p) => p.join("");
const AWS = j("AKIA", "QWERTYUIOP123456");

const diff = (...parts) => parts.join("\n") + "\n";
const file = (path, status, hunks) => {
  const head = [`diff --git a/${path} b/${path}`];
  if (status === "A") head.push("new file mode 100644", "index 0000000..1111111", "--- /dev/null", `+++ b/${path}`);
  else head.push("index 1111111..2222222", `--- a/${path}`, `+++ b/${path}`);
  return [...head, ...hunks].join("\n");
};
/** A diff that adds these lines to a new file. */
const adds = (path, lines, status = "A") => H.parseDiff(diff(file(path, status, [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)])));
/** A diff of a changed file: hunks as written (`@@ -a,b +c,d @@`, then `+` and `-` lines). */
const mod = (path, hunks) => H.parseDiff(diff(file(path, "M", hunks)));
const rows = (found) => found.map((f) => [f.kind, f.target, f.severity]);
const lines = (found) => found.map((f) => f.line);
const read = (path, text, opts) => D.findData(adds(path, text), opts);
const MIG = "db/migrations/20240101_change.sql";

// ── Plain SQL: what it finds ──
{
  assert.deepEqual(rows(read(MIG, ["DROP TABLE users;"])), [["drop-table", "users", "holds"]]);
  assert.deepEqual(rows(read(MIG, ["drop table if exists public.Users, audit cascade;"])), [["drop-table", "Users, audit", "holds"]], "case, IF EXISTS, a schema, a list");
  assert.deepEqual(rows(read(MIG, ["DROP SCHEMA app CASCADE;", "DROP DATABASE shop;"])), [["drop-database", "app", "holds"], ["drop-database", "shop", "holds"]]);
  assert.deepEqual(rows(read(MIG, ["ALTER TABLE users DROP COLUMN legacy_id;"])), [["drop-column", "users.legacy_id", "holds"]]);
  assert.deepEqual(rows(read(MIG, ['ALTER TABLE "users" DROP COLUMN IF EXISTS "legacy", DROP COLUMN b;'])), [["drop-column", "users.legacy", "holds"], ["drop-column", "users.b", "holds"]], "quoted names, two clauses");
  assert.deepEqual(rows(read(MIG, ["TRUNCATE users;", "TRUNCATE TABLE a, b RESTART IDENTITY;"])), [["truncate", "users", "holds"], ["truncate", "a, b", "holds"]]);
  assert.deepEqual(rows(read(MIG, ["DELETE FROM sessions;"])), [["delete-all", "sessions", "holds"]]);
  assert.deepEqual(rows(read(MIG, ["UPDATE users SET plan = 'free';"])), [["update-all", "users", "holds"]]);
  assert.deepEqual(rows(read(MIG, ["UPDATE users SET a = (SELECT b FROM c WHERE c.id = users.id);"])), [["update-all", "users", "holds"]], "a WHERE inside a subquery does not limit the UPDATE");
  assert.deepEqual(rows(read(MIG, ["ALTER TABLE t ALTER COLUMN c TYPE int USING c::int;", "ALTER TABLE t ALTER COLUMN d SET DATA TYPE text;"])), [["type-change", "t.c", "holds"], ["type-change", "t.d", "holds"]]);
  assert.deepEqual(rows(read(MIG, ["ALTER TABLE t ALTER COLUMN c SET NOT NULL;"])), [["not-null", "t.c", "holds"]]);
  assert.deepEqual(rows(read(MIG, ["ALTER TABLE t RENAME COLUMN a TO b;", "ALTER TABLE t RENAME TO u;"])), [["rename", "t.a to b", "holds"], ["rename", "t to u", "holds"]]);
  assert.deepEqual(rows(read(MIG, ["DROP INDEX CONCURRENTLY idx_users_email;", "ALTER TABLE t DROP CONSTRAINT t_fk;"])), [["drop-index", "idx_users_email", "warn"], ["drop-constraint", "t_fk", "warn"]], "an index or a constraint only warns");
  // MySQL and SQL Server say it their own way.
  assert.deepEqual(rows(read(MIG, ["ALTER TABLE t MODIFY COLUMN c varchar(10);", "ALTER TABLE t CHANGE c d int;", "RENAME TABLE a TO b;"])), [["type-change", "t.c", "holds"], ["rename", "t.c to d", "holds"], ["rename", "a to b", "holds"]]);
  assert.deepEqual(rows(read(MIG, ["ALTER TABLE [dbo].[t] ALTER COLUMN c varchar(10) NOT NULL;"])), [["type-change", "dbo.t.c", "holds"]]);
  // The line is where the clause is, and a statement can run over several lines.
  const multi = read(MIG, ["ALTER TABLE users", "  ADD COLUMN ok int,", "  DROP COLUMN legacy_id;"]);
  assert.deepEqual([lines(multi), multi[0].text], [[3], "ALTER TABLE users ADD COLUMN ok int, DROP COLUMN legacy_id;".replace(";", "")]);
}

// ── Plain SQL: what it leaves alone ──
{
  const none = (text, path = MIG) => assert.deepEqual(rows(read(path, text)), [], text.join(" / "));
  none(["-- DROP TABLE users;", "--TRUNCATE users;"]);
  none(["/* DROP TABLE users;", "   TRUNCATE audit; */", "SELECT 1;"]);
  none(["INSERT INTO notes (body) VALUES ('DROP TABLE users;');", "INSERT INTO notes (body) VALUES ('it''s a DELETE FROM x; fine');"]);
  none(["DELETE FROM sessions", "  WHERE expires_at < now();", "delete from t using u where t.id = u.id;"]);
  none(["UPDATE users SET plan = 'free' WHERE plan IS NULL;"]);
  none(["CREATE TABLE tmp_ids (id int);", "DROP TABLE tmp_ids;", "CREATE TEMP TABLE scratch AS SELECT 1;", "DROP TABLE scratch;"]);
  none(["CREATE TABLE fresh (a int, b int);", "ALTER TABLE fresh DROP COLUMN b;", "ALTER TABLE fresh ALTER COLUMN a SET NOT NULL;"], MIG);
  none(["CREATE TABLE a (id int, b int REFERENCES b(id) ON DELETE SET NULL ON UPDATE SET NULL);", "INSERT INTO a VALUES (1, 2) ON CONFLICT (id) DO UPDATE SET b = 2;"]);
  none(["CREATE TRIGGER t AFTER TRUNCATE ON x FOR EACH STATEMENT EXECUTE FUNCTION f();", "GRANT TRUNCATE ON x TO app;", "SELECT TRUNCATE(price, 2) FROM p;"]);
  none(["ALTER TABLE t ADD COLUMN c int NOT NULL DEFAULT 0;", "ALTER TABLE t ALTER COLUMN c DROP NOT NULL;", "ALTER TABLE t ALTER COLUMN c SET DEFAULT 1;", "ALTER TABLE t ADD COLUMN d int;"]);
  // A NOT NULL after a default or a backfill has nothing empty to refuse.
  none(["ALTER TABLE t ADD COLUMN c int DEFAULT 0;", "ALTER TABLE t ALTER COLUMN c SET NOT NULL;"]);
  none(["ALTER TABLE t ADD COLUMN c int;", "UPDATE t SET c = 0 WHERE c IS NULL;", "ALTER TABLE t ALTER COLUMN c SET NOT NULL;"]);
  none(["ALTER TABLE t ALTER COLUMN d SET DEFAULT 1, ALTER COLUMN d SET NOT NULL;"]);
  // Same text twice in a file is one decision; a line that only moved is not new.
  assert.deepEqual(rows(read(MIG, ["DROP TABLE a;", "DROP TABLE a;", "DROP TABLE b;"])), [["drop-table", "a", "holds"], ["drop-table", "b", "holds"]]);
  const moved = mod(MIG, ["@@ -1,1 +0,0 @@", "-DROP TABLE x;", "@@ -5,0 +4,1 @@", "+DROP TABLE x;"]);
  assert.deepEqual(D.findData(moved), []);
  // A table an earlier new migration of the same branch made was never in a database anyone uses; one made later, or one that was already there, was.
  const made = adds("db/migrations/001_create.sql", ["CREATE TABLE widgets (id int, color text);"]);
  assert.deepEqual(D.findData([...made, ...adds("db/migrations/002_tweak.sql", ["ALTER TABLE widgets DROP COLUMN color;", "TRUNCATE widgets;", "DROP TABLE gadgets;"])]).map((f) => f.target), ["gadgets"]);
  assert.deepEqual(D.findData([...adds("db/migrations/000_first.sql", ["ALTER TABLE widgets DROP COLUMN color;"]), ...made]).map((f) => f.target), ["widgets.color"], "a migration that runs first, on a table made after it, has something to lose");
  assert.deepEqual(D.findData([...made.map((f) => ({ ...f, status: "M" })), ...adds("db/migrations/002_tweak.sql", ["TRUNCATE widgets;"])]).map((f) => f.target), ["widgets"], "a file that was already there made nothing new");
  const railsMade = adds("db/migrate/20240101_create_widgets.rb", ["class A < ActiveRecord::Migration[7.0]", "  def change", "    create_table :widgets do |t|", "      t.string :color", "    end", "  end", "end"]);
  assert.deepEqual(D.findData([...railsMade, ...adds("db/migrate/20240102_drop_color.rb", ["class B < ActiveRecord::Migration[7.0]", "  def change", "    remove_column :widgets, :color", "    remove_column :gadgets, :color", "  end", "end"])]).map((f) => f.target), ["gadgets.color"]);
  // A deleted file adds nothing; vendored folders and other languages are not read.
  assert.deepEqual(D.findData(H.parseDiff(diff(file(MIG, "D", ["@@ -1,1 +0,0 @@", "-DROP TABLE x;"])).replace("index 1111111..2222222", "deleted file mode 100644\nindex 1111111..0000000"))), []);
  none(["DROP TABLE x;"], "node_modules/pkg/migrations/a.sql");
  none(["DROP TABLE x;"], "docs/notes.md");
}

// ── Down migrations do not count ──
{
  for (const path of ["db/migrations/001.down.sql", "db/migrations/001_add.rollback.sql", "migrations/down.sql", "db/migrate/down/002.sql", "flyway/sql/U2__undo.sql", "migrations/001-undo.sql"]) {
    assert.deepEqual(rows(read(path, ["DROP TABLE a;"])), [], path);
  }
  assert.deepEqual(rows(read("db/migrations/20240101_a.sql", ["-- +goose Up", "ALTER TABLE a DROP COLUMN b;", "-- +goose Down", "DROP TABLE a;", "ALTER TABLE a ADD COLUMN b int;"])), [["drop-column", "a.b", "holds"]]);
  assert.deepEqual(rows(read("db/migrations/20240101_a.sql", ["-- migrate:up", "TRUNCATE a;", "-- migrate:down", "DROP TABLE a;"])), [["truncate", "a", "holds"]]);
  assert.deepEqual(rows(read("db/migrations/20240101_a.sql", ["-- +goose Down", "DROP TABLE a;", "-- +goose Up", "DROP TABLE b;"])), [["drop-table", "b", "holds"]], "Up after Down is up again");
  // Rails: `def down`, `dir.down`.
  const rails = read("db/migrate/20240101_x.rb", [
    "class X < ActiveRecord::Migration[7.0]",
    "  def up",
    "    remove_column :users, :legacy_id",
    "  end",
    "  def down",
    "    drop_table :scratch",
    "    execute 'TRUNCATE x'",
    "  end",
    "end",
  ]);
  assert.deepEqual(rows(rails), [["drop-column", "users.legacy_id", "holds"]]);
  const rev = read("db/migrate/20240101_y.rb", [
    "class Y < ActiveRecord::Migration[7.0]",
    "  def change",
    "    reversible do |dir|",
    "      dir.up { execute 'DELETE FROM a' }",
    "      dir.down do",
    "        execute 'DELETE FROM b'",
    "      end",
    "    end",
    "    drop_table :c",
    "  end",
    "end",
  ]);
  assert.deepEqual(rows(rev), [["delete-all", "a", "holds"], ["drop-table", "c", "holds"]], "reversible: up counts, down does not, and what follows still counts");
  // Alembic: downgrade().
  const alembic = read("migrations/versions/abc_x.py", ["def upgrade() -> None:", "    op.drop_table('old')", "", "def downgrade() -> None:", "    op.drop_table('new')", "    op.drop_column('a', 'b')"]);
  assert.deepEqual(rows(alembic), [["drop-table", "old", "holds"]]);
  // Knex: exports.down, a named function, an arrow with no braces. TypeORM, Sequelize, Laravel and Entity Framework: a method called down.
  assert.deepEqual(rows(read("migrations/a.js", ["exports.up = (knex) => knex.schema.dropTable('a');", "exports.down = (knex) => knex.schema.dropTable('b');"])), [["drop-table", "a", "holds"]]);
  assert.deepEqual(rows(read("migrations/b.js", ["export async function up(knex) {", "  await knex.schema.dropTable('a');", "}", "export async function down(knex) {", "  await knex.schema.dropTable('b');", "}"])), [["drop-table", "a", "holds"]]);
  const typeorm = read("src/migrations/1700-X.ts", [
    "export class X1700 implements MigrationInterface {",
    "  public async up(queryRunner: QueryRunner): Promise<void> {",
    '    await queryRunner.query(`ALTER TABLE "user" DROP COLUMN "x"`);',
    "  }",
    "  public async down(queryRunner: QueryRunner): Promise<void> {",
    "    await queryRunner.query(`DROP TABLE bar`);",
    "    await queryRunner.dropTable('foo');",
    "  }",
    "}",
  ]);
  assert.deepEqual(rows(typeorm), [["drop-column", "user.x", "holds"]]);
  const sequelize = read("migrations/2024-x.js", ["module.exports = {", "  up: async (queryInterface) => {", "    await queryInterface.removeColumn('Users', 'x');", "  },", "  down: async (queryInterface) => {", "    await queryInterface.dropTable('Users');", "  },", "};"]);
  assert.deepEqual(rows(sequelize), [["drop-column", "Users.x", "holds"]]);
  const laravel = read("database/migrations/2024_x.php", [
    "<?php",
    "return new class extends Migration {",
    "  public function up(): void {",
    "    Schema::dropIfExists('users');",
    "  }",
    "  public function down(): void {",
    "    Schema::dropIfExists('x');",
    "  }",
    "};",
  ]);
  assert.deepEqual(rows(laravel), [["drop-table", "users", "holds"]]);
  const ef = read("Migrations/2024_x.cs", [
    "public partial class X : Migration {",
    "  protected override void Up(MigrationBuilder migrationBuilder) {",
    '    migrationBuilder.DropTable(name: "Users");',
    "  }",
    "  protected override void Down(MigrationBuilder migrationBuilder) {",
    '    migrationBuilder.DropTable(name: "Other");',
    "  }",
    "}",
  ]);
  assert.deepEqual(rows(ef), [["drop-table", "Users", "holds"]]);
  // Django: what RunSQL and RunPython keep for the rollback.
  const django = read("app/migrations/0002_x.py", [
    "class Migration(migrations.Migration):",
    "    operations = [",
    "        migrations.RunSQL('UPDATE t SET a = 1', reverse_sql='DELETE FROM t'),",
    "        migrations.RunSQL(sql='DROP TABLE x', reverse_sql=migrations.RunSQL.noop),",
    "        migrations.RunPython(forwards, reverse_code=backwards),",
    "    ]",
  ]);
  assert.deepEqual(rows(django), [["update-all", "t", "holds"], ["drop-table", "x", "holds"]]);
}

// ── Seeds, fixtures, tests and code outside migrations ──
{
  assert.deepEqual(rows(read("db/seeds/seed.sql", ["TRUNCATE users;"])), [["truncate", "users", "warn"]], "TRUNCATE in a seed file warns");
  assert.deepEqual(rows(read("prisma/seed.sql", ["DELETE FROM users;"])), [["delete-all", "users", "warn"]]);
  assert.deepEqual(rows(read("tests/fixtures/reset.sql", ["DELETE FROM users;"])), [["delete-all", "users", "warn"]], "a SQL fixture warns");
  assert.deepEqual(rows(read("db/dump.sql", ["DROP TABLE IF EXISTS users;"])), [["drop-table", "users", "warn"]]);
  assert.deepEqual(rows(read("tests/migrations/001.sql", ["DROP TABLE a;"])), [["drop-table", "a", "warn"]], "a migrations folder under tests/ is a test's");
  assert.deepEqual(rows(read("scripts/cleanup.sql", ["DROP TABLE old_logs;"])), [["drop-table", "old_logs", "holds"]], "a .sql file anywhere else is read as a migration");
  assert.deepEqual(rows(read("db/seeds/01_users.js", ["exports.seed = async (knex) => {", "  await knex('users').truncate();", "};"])), [["truncate", "users", "warn"]]);
  assert.deepEqual(rows(read("db/migrate/20240101_create_test.rb", ["class X < ActiveRecord::Migration[7.0]", "  def up", "    drop_table :old", "  end", "end"])), [["drop-table", "old", "holds"]], "a migration whose name ends in _test is still one");
  // Code outside migrations and seeds is never read: drop_table in a test is a fixture.
  for (const [path, text] of [
    ["tests/test_models.py", ["def test_x(op):", "    op.drop_table('x')"]],
    ["spec/models/user_spec.rb", ["  drop_table :users", "  execute 'DELETE FROM users'"]],
    ["src/db/helpers.ts", ["await queryRunner.dropTable('x');", "await knex.schema.dropTable('y');"]],
    ["src/app.test.ts", ["await queryRunner.query('TRUNCATE x');"]],
    ["lib/tasks/db.rake", ["task :x do", "  drop_table :users", "end"]],
  ]) assert.deepEqual(rows(read(path, text)), [], path);
}

// ── Migration code: each tool ──
{
  const rails = read("db/migrate/20240101_x.rb", [
    "class X < ActiveRecord::Migration[7.0]",
    "  def up",
    "    remove_column :users, :legacy_id",
    "    remove_columns :users, :a, :b",
    "    drop_table :old",
    "    change_column :users, :age, :bigint",
    "    change_column_default :users, :age, 0",
    "    rename_column :users, :a, :b",
    "    rename_table :x, :y",
    "    remove_index :users, :email",
    "    execute <<~SQL",
    "      DELETE FROM sessions",
    "    SQL",
    '    execute "UPDATE users SET a = 1"',
    "    change_column_null :users, :email, false",
    "    change_column_null :users, :name, false, ''",
    "    User.delete_all",
    "    User.where(a: 1).delete_all",
    "    # drop_table :commented",
    '    puts "drop_table :in_a_string"',
    "  end",
    "end",
  ]);
  assert.deepEqual(rows(rails), [
    ["drop-column", "users.legacy_id", "holds"],
    ["drop-column", "users.a, b", "holds"],
    ["drop-table", "old", "holds"],
    ["type-change", "users.age", "holds"],
    ["rename", "users.a to b", "holds"],
    ["rename", "x to y", "holds"],
    ["drop-index", "email", "warn"],
    ["delete-all", "sessions", "holds"],
    ["update-all", "users", "holds"],
    ["not-null", "users.email", "holds"],
    ["delete-all", "User", "holds"],
  ]);
  // A column Rails adds with a default needs no backfill for its NOT NULL.
  assert.deepEqual(rows(read("db/migrate/20240102_x.rb", ["class X < ActiveRecord::Migration[7.0]", "  def change", "    add_column :users, :n, :integer, default: 0", "    change_column_null :users, :n, false", "  end", "end"])), []);

  const alembic = read("migrations/versions/abc_x.py", [
    "def upgrade():",
    "    op.drop_table('old')",
    "    op.drop_column('users', 'legacy')",
    "    op.alter_column('users', 'age', type_=sa.BigInteger())",
    "    op.alter_column('users', 'name', nullable=False)",
    "    op.alter_column('users', 'ok', nullable=False, server_default='x')",
    "    op.alter_column('users', 'a', new_column_name='b')",
    "    op.alter_column('users', 'comment_only', comment='x')",
    "    op.drop_constraint('fk_a', 'users', type_='foreignkey')",
    '    op.execute("DROP TABLE x")',
    "    with op.batch_alter_table('posts') as batch_op:",
    "        batch_op.drop_column('body')",
  ]);
  assert.deepEqual(rows(alembic), [
    ["drop-table", "old", "holds"],
    ["drop-column", "users.legacy", "holds"],
    ["type-change", "users.age", "holds"],
    ["not-null", "users.name", "holds"],
    ["rename", "users.a to b", "holds"],
    ["drop-constraint", "fk_a", "warn"],
    ["drop-table", "x", "holds"],
    ["drop-column", "posts.body", "holds"],
  ]);
  // An Alembic backfill before the NOT NULL, and a table made by create_table in the same file.
  assert.deepEqual(
    rows(read("migrations/versions/abc_y.py", ["def upgrade():", "    op.add_column('t', sa.Column('c', sa.Integer()))", "    op.execute(\"UPDATE t SET c = 0\")", "    op.alter_column('t', 'c', nullable=False)", "    op.create_table('tmp')", "    op.drop_table('tmp')"])),
    [["update-all", "t", "holds"]],
  );

  const django = read("app/migrations/0002_x.py", [
    "class Migration(migrations.Migration):",
    "    operations = [",
    "        migrations.RemoveField(model_name='user', name='email'),",
    "        migrations.DeleteModel(name='Old'),",
    "        migrations.AlterField(model_name='user', name='age', field=models.IntegerField()),",
    "        migrations.RenameField(model_name='user', old_name='a', new_name='b'),",
    "        migrations.RunSQL('DROP TABLE legacy'),",
    "        migrations.AddField(model_name='user', name='x', field=models.IntegerField(default=0)),",
    "    ]",
  ]);
  assert.deepEqual(rows(django), [
    ["drop-column", "user.email", "holds"],
    ["drop-table", "Old", "holds"],
    ["type-change", "user.age", "holds"],
    ["rename", "user.a to b", "holds"],
    ["drop-table", "legacy", "holds"],
  ]);

  const knex = read("migrations/2024_x.js", [
    "exports.up = function (knex) {",
    "  return knex.schema",
    "    .dropTable('users')",
    "    .alterTable('p', (table) => {",
    "      table.dropColumn('email');",
    "      table.string('title', 10).alter();",
    "      table.dropIndex('idx');",
    "    })",
    "    .raw('TRUNCATE logs');",
    "};",
  ]);
  assert.deepEqual(rows(knex), [
    ["drop-table", "users", "holds"],
    ["drop-column", "p.email", "holds"],
    ["type-change", "p.title", "holds"],
    ["drop-index", "idx", "warn"],
    ["truncate", "logs", "holds"],
  ]);

  const seq = read("migrations/2024-x.js", [
    "module.exports = {",
    "  up: async (queryInterface, Sequelize) => {",
    "    await queryInterface.removeColumn('Users', 'x');",
    "    await queryInterface.bulkDelete('Users', null, {});",
    "    await queryInterface.bulkDelete('Users', { id: 1 });",
    "    await queryInterface.changeColumn('Users', 'y', { type: Sequelize.STRING });",
    "    await queryInterface.renameColumn('Users', 'a', 'b');",
    "    await queryInterface.sequelize.query('DELETE FROM logs');",
    "    // await queryInterface.dropTable('commented');",
    "  },",
    "};",
  ]);
  assert.deepEqual(rows(seq), [
    ["drop-column", "Users.x", "holds"],
    ["delete-all", "Users", "holds"],
    ["type-change", "Users.y", "holds"],
    ["rename", "Users.a to b", "holds"],
    ["delete-all", "logs", "holds"],
  ]);

  assert.deepEqual(
    rows(read("database/migrations/2024_x.php", ["<?php", "return new class extends Migration {", "  public function up(): void {", "    Schema::table('posts', function (Blueprint $table) {", "      $table->dropColumn('body');", "      $table->string('title', 10)->change();", "    });", "    DB::statement('TRUNCATE TABLE logs');", "  }", "};"])),
    [["drop-column", "posts.body", "holds"], ["type-change", "posts.title", "holds"], ["truncate", "logs", "holds"]],
  );
  assert.deepEqual(
    rows(read("Migrations/2024_x.cs", ["public partial class X : Migration {", "  protected override void Up(MigrationBuilder migrationBuilder) {", '    migrationBuilder.DropColumn(name: "Email", table: "People");', '    migrationBuilder.AlterColumn<string>(name: "Name", table: "People", type: "nvarchar(10)");', '    migrationBuilder.Sql("DELETE FROM Logs");', "  }", "}"])),
    [["drop-column", "People.Email", "holds"], ["type-change", "People.Name", "holds"], ["delete-all", "Logs", "holds"]],
  );
}

// ── Prisma and Drizzle schemas ──
{
  const prisma = mod("prisma/schema.prisma", [
    "@@ -3,3 +2,0 @@",
    "-model Old {",
    "-  id Int @id",
    "-  name String",
    "-}",
    "@@ -9,1 +6,0 @@",
    "-  legacyId String?",
    "@@ -10,1 +6,0 @@",
    "-  author User @relation(fields: [authorId], references: [id])",
    "@@ -12,1 +8,1 @@",
    "-  age Int",
    "+  age String",
    "@@ -14,1 +10,1 @@",
    "-  email String",
    "+  email String @unique",
    "@@ -16,1 +12,1 @@",
    "-  nick String?",
    "+  nick String",
    "@@ -18,1 +14,1 @@",
    "-  full String",
    '+  full String @map("full_name")',
    "@@ -20,3 +16,0 @@",
    "-enum Role {",
    "-  ADMIN",
    "-}",
  ]);
  assert.deepEqual(rows(D.findData(prisma)), [
    ["drop-table", "Old", "holds"],
    ["type-change", "age (Int to String)", "holds"],
    ["drop-column", "legacyId", "holds"],
    ["unique", "email", "warn"],
    ["not-null", "nick", "holds"],
    ["rename", "full (full to full_name)", "holds"],
  ]);
  // A field removed here is not paired with a field of the same name added to another model; and a model that is new has no rows.
  assert.deepEqual(rows(D.findData(mod("prisma/schema.prisma", ["@@ -3,1 +2,0 @@", "-  name String", "@@ -9,0 +8,1 @@", "+  name String?"]))), [["drop-column", "name", "holds"]]);
  assert.deepEqual(rows(D.findData(adds("prisma/schema.prisma", ["model A {", "  id Int @id", "  email String @unique", "  @@unique([id, email])", "}"]))), []);
  // A multi-field unique rule inside a model that was already there.
  const added = mod("prisma/schema.prisma", ["@@ -5,0 +6,1 @@", "+  @@unique([a, b])"]);
  const whole = ["model A {", "  id Int @id", "  a Int", "  b Int", "", "  @@unique([a, b])", "}"].join("\n");
  assert.deepEqual(rows(D.findData(added, { contents: new Map([["prisma/schema.prisma", whole]]) })), [["unique", "A (a, b)", "warn"]]);
  assert.deepEqual(rows(D.findData(added)), [], "alone, the added line does not say which model it is in, so it is not guessed");
  assert.deepEqual(rows(D.findData(adds("prisma/schema.prisma", whole.split("\n")))), [], "in a model that is new there are no rows to repeat");

  const drizzle = mod("src/db/schema.ts", [
    "@@ -3,1 +2,0 @@",
    "-  legacy: text('legacy'),",
    "@@ -9,1 +8,1 @@",
    "-  name: text('name'),",
    "+  name: varchar('name', { length: 10 }),",
    "@@ -20,3 +19,0 @@",
    "-export const old = pgTable('old', {",
    "-  id: serial('id').primaryKey(),",
    "-});",
    "@@ -30,1 +28,0 @@",
    "-  label: z.string(),",
  ]);
  assert.deepEqual(rows(D.findData(drizzle, { contents: new Map([["src/db/schema.ts", "import { pgTable } from 'drizzle-orm/pg-core';"]]) })), [
    ["drop-column", "legacy", "warn"],
    ["drop-table", "old", "warn"],
  ], "a Drizzle schema warns: the SQL it generates is read when it lands");
  assert.equal(D.findData(drizzle).length, 2, "a removed pgTable line in the diff is enough to know it is Drizzle");
  const colOnly = mod("src/db/schema.ts", ["@@ -3,1 +2,0 @@", "-  legacy: text('legacy'),"]);
  assert.deepEqual(D.findData(colOnly), [], "a column line alone could be anything");
  assert.deepEqual(rows(D.findData(colOnly, { contents: new Map([["src/db/schema.ts", "export const t = pgTable('t', {});"]]) })), [["drop-column", "legacy", "warn"]]);
  assert.deepEqual(rows(D.findData(mod("src/other.ts", ["@@ -3,1 +2,0 @@", "-  legacy: text('legacy'),"]))), []);
}

// ── Reset commands ──
{
  const ci = ".github/workflows/deploy.yml";
  const cmd = (path, text) => rows(D.findData(adds(path, text)));
  assert.deepEqual(cmd(ci, ["      - run: npx prisma migrate reset --force"]), [["reset", "prisma migrate reset", "holds"]], "held in a CI file");
  assert.deepEqual(cmd("scripts/dev.sh", ["npx prisma migrate reset --force"]), [["reset", "prisma migrate reset", "warn"]], "a warning elsewhere");
  assert.deepEqual(cmd("Makefile", ["reset:", "\tprisma db push --force-reset", "\trails db:drop db:create"]), [["reset", "prisma db push --force-reset", "warn"], ["reset", "rails db:drop", "warn"]]);
  assert.deepEqual(cmd(ci, ["      - run: prisma db push --accept-data-loss"]), [["reset", "prisma db push --accept-data-loss", "holds"]]);
  assert.deepEqual(cmd(ci, ["      - run: rails db:reset"]), [["reset", "rails db:reset", "holds"]]);
  assert.deepEqual(cmd(ci, ["      - run: dropdb prod_shop", "      - run: flyway clean", "      - run: terraform destroy -auto-approve", "      - run: kubectl delete namespace shop", "      - run: kubectl delete pvc data"]).map((r) => r[1]), ["dropdb", "flyway clean", "terraform destroy", "kubectl delete namespace", "kubectl delete pvc"]);
  assert.deepEqual(cmd(ci, ['      - run: psql -c "DROP DATABASE shop"']), [["reset", "DROP DATABASE", "holds"]]);
  // supabase db reset resets the local copy; aimed at a linked project or another URL it is the real one.
  assert.deepEqual(cmd(ci, ["      - run: supabase db reset", "      - run: supabase db reset --db-url postgresql://postgres@localhost:54322/postgres"]), []);
  assert.deepEqual(cmd(ci, ["      - run: supabase db reset --linked"]), [["reset", "supabase db reset --linked", "holds"]]);
  assert.deepEqual(cmd(ci, ["      - run: supabase db reset --db-url postgresql://postgres@db.example.com:5432/postgres"]), [["reset", "supabase db reset --db-url", "holds"]]);
  // A reset aimed at a test database or localhost is routine; one in a test folder never holds.
  assert.deepEqual(cmd(ci, ["      - run: RAILS_ENV=test rails db:reset", "      - run: dropdb app_test", "      - run: prisma migrate reset --force # DATABASE_URL=postgres://localhost/x"]).map((r) => r[2]), ["warn", "warn", "warn"]);
  assert.deepEqual(cmd("tests/e2e/setup.sh", ["prisma migrate reset --force"]), [["reset", "prisma migrate reset", "warn"]]);
  assert.deepEqual(cmd("e2e/run.sh", ["prisma migrate reset --force"]).map((r) => r[2]), ["warn"]);
  // package.json: a script that runs on its own holds, a manual one warns.
  assert.deepEqual(cmd("package.json", ['  "db:reset": "prisma migrate reset",', '  "deploy": "prisma db push --accept-data-loss",', '  "postinstall": "prisma migrate reset --force",', '  "test": "prisma migrate reset --force && jest"']).map((r) => r[2]), ["warn", "holds", "holds", "warn"]);
  // Printing a command, a comment and a line that was already there are not new resets.
  assert.deepEqual(cmd("scripts/x.sh", ["# prisma migrate reset", "echo 'run prisma migrate reset to start over'", 'echo "DROP DATABASE x" | psql']).map((r) => r[1]), ["DROP DATABASE"]);
  assert.deepEqual(D.findData(mod(ci, ["@@ -3,1 +3,1 @@", "-      - run: prisma migrate reset", "+      - run: prisma migrate reset"])), []);
  assert.deepEqual(cmd("docs/guide.md", ["Run `prisma migrate reset` to start over."]), []);
  // The why says where it sits.
  const held = D.findData(adds(ci, ["      - run: terraform destroy"]))[0];
  assert.equal(held.why, "Runs terraform destroy: it wipes what it runs against, data included. It is in a CI or deploy file, so it runs without anyone choosing to.");
  assert.ok(D.findData(adds("scripts/x.sh", ["terraform destroy"]))[0].why.endsWith("It is in a script: it only runs when someone runs it."));
}

// ── Redaction, the cut, keys and words ──
{
  const found = read(MIG, [`UPDATE users SET api_key = '${AWS}';`, "UPDATE t SET password = 'hunter2hunter2';"]);
  assert.equal(found.length, 2);
  for (const f of found) assert.ok(!f.text.includes(AWS) && !f.text.includes("hunter2"), f.text);
  const url = D.findData(adds(".github/workflows/ci.yml", ["      - run: PGPASSWORD=s3cr3tpw dropdb postgres://bob:pw123@db.example.com/prod"]))[0];
  assert.ok(!url.text.includes("s3cr3tpw") && !url.text.includes("pw123"), url.text);
  assert.ok(url.text.includes("dropdb"));
  // Cut to 160 characters, with an ellipsis, after the statement is redacted.
  const long = read(MIG, [`DELETE FROM users_with_a_long_name -- all of them`, `  ;`.padEnd(200, " ")]);
  assert.equal(long[0].text, "DELETE FROM users_with_a_long_name");
  const wide = read(MIG, [`ALTER TABLE users DROP COLUMN legacy_id, ${Array.from({ length: 20 }, (_, i) => `ADD COLUMN extra_${i} int`).join(", ")};`]);
  assert.equal(wide[0].text.length, 160);
  assert.ok(wide[0].text.endsWith("…"));
  // The statement shows its strings and not its comments.
  assert.equal(read(MIG, ["UPDATE users SET plan = 'free'; -- everyone"])[0].text, "UPDATE users SET plan = 'free'");
  // The key: the same statement is the same key wherever it moves; a different one is another.
  const k1 = read(MIG, ["DROP TABLE a;"])[0].key;
  const k2 = read(MIG, ["-- note", "", "DROP TABLE   a ;"])[0].key;
  const k3 = read(MIG, ["DROP TABLE b;"])[0].key;
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
  assert.ok(k1.startsWith(D.KEY_DATA) && D.isDataKey(k1) && !D.isDataKey("secret:x"));
  assert.equal(S.keyKind(k1), "skip", "the 1.13 reader doesn't know the new prefix: the client and the daemon ask isDataKey first");
  // The words, in English, and in every language the screens have.
  assert.equal(read(MIG, ["ALTER TABLE users DROP COLUMN email;"])[0].why, "Drops the column users.email: its data is gone once this runs");
  for (const kind of ["drop-table", "drop-database", "drop-column", "truncate", "delete-all", "update-all", "type-change", "not-null", "rename", "drop-index", "drop-constraint", "unique", "reset"]) {
    const en = D.DATA_WORDS[kind];
    assert.ok(en.includes("{target}"), kind);
    assert.ok(typeof ES_DATA[en] === "string" && ES_DATA[en].includes("{target}"), `Spanish for ${kind}`);
  }
  for (const en of Object.values(D.RESET_WHERE)) assert.ok(ES_DATA[en], en);
  assert.equal(D.dataWords("drop-column", "$& a.b"), "Drops the column $& a.b: its data is gone once this runs", "a target is not a replacement pattern");
  assert.equal(D.dataAction({ kind: "drop-column", target: "users.legacy_id" }), "drops users.legacy_id");
  // The shape the RPC carries.
  assert.doesNotThrow(() => dataOut.parse({ ...found[0], kept: null }));
}

// ── The whole file, when the daemon reads it ──
{
  // A WHERE on a line the diff didn't touch, and a down section that began above the hunk.
  const whereAbove = mod("db/migrations/005.sql", ["@@ -1,0 +1,1 @@", "+DELETE FROM x"]);
  assert.deepEqual(rows(D.findData(whereAbove)), [["delete-all", "x", "holds"]], "alone, the added line is a DELETE with nothing after it");
  assert.deepEqual(D.findData(whereAbove, { contents: new Map([["db/migrations/005.sql", "DELETE FROM x\nWHERE id = 1;\nSELECT 1;"]]) }), []);
  const inDown = mod("migrations/001.js", ["@@ -3,0 +4,1 @@", "+    .dropTable('a');"]);
  assert.deepEqual(rows(D.findData(inDown)), [["drop-table", "a", "holds"]]);
  assert.deepEqual(D.findData(inDown, { contents: new Map([["migrations/001.js", "exports.up = () => {};\nexports.down = function(knex) {\n  return knex.schema\n    .dropTable('a');\n};"]]) }), []);
  // A comment that began above the hunk.
  const comment = mod("db/migrations/006.sql", ["@@ -2,0 +3,1 @@", "+DROP TABLE a;"]);
  assert.deepEqual(D.findData(comment, { contents: new Map([["db/migrations/006.sql", "/*\nold notes\nDROP TABLE a;\n*/"]]) }), []);
  // Contents that no longer say what the diff added are not trusted: the added lines are read alone.
  assert.deepEqual(rows(D.findData(whereAbove, { contents: new Map([["db/migrations/005.sql", "something else entirely"]]) })), [["delete-all", "x", "holds"]]);
  assert.equal(D.wantsContents({ path: "db/migrations/001.sql", status: "M" }), true);
  assert.equal(D.wantsContents({ path: "db/migrations/001.sql", status: "A" }), false);
  assert.equal(D.wantsContents({ path: "src/app.ts", status: "M" }), false);
  assert.equal(D.wantsContents({ path: "prisma\\schema.prisma", status: "M" }), true);
  // Nothing in a hostile file throws.
  for (const text of ["'".repeat(500), '"'.repeat(501), "/*".repeat(300), "(".repeat(2000), "$$".repeat(400), "<<~SQL\n".repeat(50), "def down(\n".repeat(40), "`${".repeat(200)]) {
    for (const path of ["db/migrations/a.sql", "db/migrate/a.rb", "migrations/versions/a.py", "migrations/a.js", "database/migrations/a.php", "prisma/schema.prisma", "Migrations/a.cs"]) {
      assert.doesNotThrow(() => D.findData(adds(path, text.split("\n"))), path);
    }
  }
  // Findings are capped, a file at a time and all together.
  const many = read(MIG, Array.from({ length: 100 }, (_, i) => `DROP TABLE t${i};`));
  assert.equal(many.length, 15);
  assert.equal(D.findData(Array.from({ length: 10 }, (_, i) => adds(`db/migrations/${i}.sql`, Array.from({ length: 10 }, (_, k) => `DROP TABLE t${i}_${k};`))[0])).length, 40);
}

// ── The line for Checked by Faro ──
{
  const kept = { reason: "backfilled in #812", at: "2026-01-01T00:00:00Z" };
  const f = (kind, target, severity, k = null, path = "db/m.sql", line = 3) => ({ path, line, kind, target, severity, kept: k });
  assert.equal(D.dataLine(undefined), null, "an older daemon's read says nothing, not all clear");
  assert.equal(D.dataLine(null), null);
  assert.equal(D.dataLine([]), "Data at risk: none");
  assert.equal(D.dataLine([f("drop-column", "users.legacy_id", "holds", kept)]), "Data at risk: 1 kept with a reason (drops users.legacy_id: 'backfilled in #812')");
  assert.equal(D.dataLine([f("drop-column", "users.legacy_id", "holds")]), "Data at risk: 1 nobody decided about (drops users.legacy_id at db/m.sql:3)");
  assert.equal(
    D.dataLine([f("drop-column", "a.b", "holds", kept), f("truncate", "logs", "holds"), f("drop-index", "idx", "warn", null, "db/n.sql", 9)]),
    "Data at risk: 1 kept with a reason (drops a.b: 'backfilled in #812'); 1 nobody decided about (empties logs at db/m.sql:3); 1 to look at (drops the index idx at db/n.sql:9)",
  );
  const lots = D.dataLine(Array.from({ length: 4 }, (_, i) => f("truncate", `t${i}`, "holds")));
  assert.equal(lots, "Data at risk: 4 nobody decided about (empties t0 at db/m.sql:3; empties t1 at db/m.sql:3 and 2 more)");
  // What goes into a PR description is plain: no tag, no line break, no quote that ends the reason, no key.
  const nasty = D.dataLine([f("drop-column", "a<script>.b", "holds", { reason: `it's "fine"\n<b>ok</b> ${AWS}`, at: "x" })]);
  assert.ok(!nasty.includes("<") && !nasty.includes("\n") && !nasty.includes(AWS), nasty);
  assert.ok(nasty.startsWith("Data at risk: 1 kept with a reason (drops a&lt;script&gt;.b: 'it\"s \"fine\" &lt;b&gt;ok"), nasty);
}

// ── What holds, and how it reads ──
{
  const kept = { reason: "reviewed", at: "2026-01-01T00:00:00Z" };
  const d = (severity, k = null, path = "db/m.sql", line = 1) => ({ path, line, kind: "drop-table", target: "a", text: "DROP TABLE a", severity, why: "", key: `data:${path}:${line}${severity}`, kept: k });
  const h = { skipped: [], data: [d("holds"), d("holds", null, "db/n.sql", 4), d("holds", kept, "db/o.sql", 2), d("warn", null, "db/p.sql", 7)] };
  // Only an undecided finding that holds counts: a kept one and a warning do not.
  assert.deepEqual(H.heldCounts(h), { skipped: 0, secrets: 0, hidden: 0, deps: 0, data: 2 });
  assert.equal(H.heldTotal(H.heldCounts(h)), 2);
  assert.deepEqual(H.heldItems(h), ["db/m.sql:1", "db/n.sql:4"]);
  assert.equal(H.heldPhrase({ data: 1 }), "1 data risk");
  assert.equal(H.heldPhrase({ data: 2 }), "2 data risks");
  assert.equal(H.heldWords(H.heldCounts(h)), "Held: 2 data risks");
  assert.equal(H.heldWords({ secrets: 1, data: 1, skipped: 2 }), "Held: 1 secret · 1 data risk · 2 skipped tests", "the order of the hold lists");
  assert.equal(H.heldTotal({ secrets: 1, hidden: 1, deps: 1, data: 1, skipped: 1 }), 5);
  assert.equal(H.heldTotal({ secrets: 1, skipped: 1 }), 2, "an answer with no data count");
  assert.equal(H.isHold(H.heldWords({ data: 1 })), true);
  // The setting off: listed, never holding. Safety's own setting is another thing.
  assert.deepEqual(H.heldCounts({ ...h, dataHolds: false }), { skipped: 0, secrets: 0, hidden: 0, deps: 0 });
  assert.deepEqual(H.heldItems({ ...h, dataHolds: false }), []);
  assert.deepEqual(H.heldCounts({ ...h, safetyHolds: false }), { skipped: 0, secrets: 0, hidden: 0, deps: 0, data: 2 });
  // Older answers: no data field, and counts without a data count read as they always did.
  assert.deepEqual(H.heldCounts({ skipped: [] }), { skipped: 0, secrets: 0, hidden: 0, deps: 0 });
  assert.deepEqual(H.heldItems({ skipped: [] }), []);
  assert.equal(H.heldPhrase({ secrets: 0, hidden: 0, deps: 0, skipped: 0 }), "0 skipped tests");
  // The answer the Changes tab reads keeps the new fields, and an old answer without them still parses.
  const answer = { base: null, files: 1, skipped: [], tests: { deletedFiles: [], removedAssertions: 0, removedTests: 0, loosened: [] }, ci: { touched: [], weakened: [] }, duplicates: [], blind: [], at: "x" };
  assert.equal(hardChecksOut.parse(answer).data, undefined);
  const wire = hardChecksOut.parse({ ...answer, dataHolds: false, data: [{ ...read(MIG, ["DROP TABLE a;"])[0], kept: null }] });
  assert.equal(wire.dataHolds, false);
  assert.equal(wire.data[0].kind, "drop-table");
  // The merge's refusal says what holds, and where.
  const status = { available: true, reason: null, checks: { passing: 1, failing: 0, pending: 0, failed: [] }, threads: [], watching: null, pr: { number: 7, url: "u", title: "t", state: "OPEN", draft: false, mergeable: "MERGEABLE", review: null, branch: "b", head: "a".repeat(40) } };
  const hold = { n: 2, items: ["db/m.sql:1", "db/n.sql:4"], counts: { secrets: 0, hidden: 0, deps: 0, skipped: 0, data: 2 } };
  const ran = [];
  const gh = async (_c, args) => (ran.push(args), { ok: true, stdout: "", stderr: "", missing: false });
  await assert.rejects(P.mergePrDetailed("/r", {}, { status: async () => status, hold: async () => hold, gh }), (e) => e.message.startsWith("Held: 2 data risks: db/m.sql:1, db/n.sql:4.") && P.isHold(e.message));
  assert.equal(ran.length, 0);
  const anyway = await P.mergePrDetailed("/r", { anyway: true }, { status: async () => status, hold: async () => hold, gh });
  assert.deepEqual([anyway.merged, anyway.anyway, anyway.held], [true, true, 2]);
  assert.ok(anyway.message.includes("2 data risks"), anyway.message);
}

// ── Keeping one: the daemon's side ──
{
  const f = { ...read(MIG, ["ALTER TABLE users DROP COLUMN legacy_id;"])[0], kept: null };
  const warn = { ...read(MIG, ["DROP INDEX idx;"])[0], kept: null };
  assert.deepEqual(SW.findingFor({ data: [f, warn] }, f.key), { what: "a change that puts data at risk", where: "db/migrations/20240101_change.sql:1 (drops users.legacy_id)", holds: true });
  assert.equal(SW.findingFor({ data: [f, warn] }, warn.key).holds, false, "a warning holds nothing, so there is nothing to keep");
  assert.equal(SW.findingFor({ data: [f] }, "data:other"), null);
  assert.equal(SW.findingFor({ secrets: [], hidden: [], deps: [] }, f.key), null, "an answer with no data findings");
}

// ── Branch to merge: a migration that drops a column ──
{
  const dir = await mkdtemp(join(tmpdir(), "faro-data-"));
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  const put = async (path, text) => {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), text);
  };
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.email", "faro@example.com");
    git("config", "user.name", "Faro");
    git("config", "commit.gpgsign", "false");
    git("config", "core.autocrlf", "false");
    await put("db/migrations/001_init.sql", "-- +goose Up\nCREATE TABLE users (id int, email text, legacy_id int);\n-- +goose Down\nDROP TABLE users;\n");
    await put("README.md", "# app\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "agent/cleanup");
    await put("db/migrations/002_drop_legacy.sql", "-- Drop the old id\nALTER TABLE users\n  DROP COLUMN legacy_id;\n");
    // An edit under the Down marker of a migration that was already there: it only runs on a rollback.
    await put("db/migrations/001_init.sql", "-- +goose Up\nCREATE TABLE users (id int, email text, legacy_id int);\n-- +goose Down\nDROP TABLE users;\nDROP TABLE users_archive;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "drop the legacy id");
    SH.resetHardChecks();
    SH.setSafetySettings(null);

    const h = await SH.readHardChecks(dir, { fresh: true });
    assert.deepEqual(h.data.map((f) => [f.path, f.line, f.kind, f.target, f.severity, f.kept]), [["db/migrations/002_drop_legacy.sql", 3, "drop-column", "users.legacy_id", "holds", null]]);
    assert.equal(h.dataHolds, true);
    // It holds, and the words say what.
    let hold = await SH.mergeHold(dir);
    assert.deepEqual(hold, { n: 1, items: ["db/migrations/002_drop_legacy.sql:3"], counts: { secrets: 0, hidden: 0, deps: 0, skipped: 0, data: 1 } });
    assert.equal(H.heldWords(hold.counts), "Held: 1 data risk");
    await assert.rejects(P.mergePrDetailed("/r", {}, { status: async () => status(), hold: () => SH.mergeHold(dir), gh: async () => ({ ok: true, stdout: "", stderr: "", missing: false }) }), /^Error: Held: 1 data risk: db\/migrations\/002_drop_legacy\.sql:3\. Fix it, or keep it with a reason/);
    function status() {
      return { available: true, reason: null, checks: { passing: 1, failing: 0, pending: 0, failed: [] }, threads: [], watching: null, pr: { number: 9, url: "u", title: "t", state: "OPEN", draft: false, mergeable: "MERGEABLE", review: null, branch: "b", head: "b".repeat(40) } };
    }

    // Keeping it with a reason releases it; an empty reason is refused; the reason goes in the line for the PR.
    assert.throws(() => SH.keepDecision(dir, h.data[0].key, "  "), /Say why/);
    SH.keepDecision(dir, h.data[0].key, "Backfilled in #812; nothing reads it", "2026-01-01T00:00:00Z");
    const after = await SH.readHardChecks(dir, { fresh: true });
    assert.equal(after.data[0].kept.reason, "Backfilled in #812; nothing reads it");
    assert.deepEqual((await SH.mergeHold(dir)).counts, { secrets: 0, hidden: 0, deps: 0, skipped: 0 });
    assert.equal((await SH.mergeHold(dir)).n, 0);
    assert.equal(D.dataLine(after.data), "Data at risk: 1 kept with a reason (drops users.legacy_id: 'Backfilled in #812; nothing reads it')");
    const merged = await P.mergePrDetailed("/r", {}, { status: async () => status(), hold: () => SH.mergeHold(dir), gh: async () => ({ ok: true, stdout: "", stderr: "", missing: false }) });
    assert.equal(merged.merged, true);
    // Let go of it: it holds again.
    SH.unkeepSkip(dir, h.data[0].key);
    assert.equal((await SH.mergeHold(dir)).counts.data, 1);

    // The setting off: listed, and nothing holds. Safety's own switch doesn't change it.
    SH.setSafetySettings(async () => ({ dataHolds: false }));
    const off = await SH.readHardChecks(dir, { fresh: true });
    assert.equal(off.dataHolds, false);
    assert.equal(off.data.length, 1);
    assert.deepEqual(await SH.mergeHold(dir), { n: 0, items: [], counts: { secrets: 0, hidden: 0, deps: 0, skipped: 0 } });
    SH.setSafetySettings(async () => ({ safetyHolds: false }));
    assert.equal((await SH.mergeHold(dir)).counts.data, 1);
    SH.setSafetySettings(async () => null);
    assert.equal((await SH.readHardChecks(dir, { fresh: true })).dataHolds, true, "unreadable settings: the holds stay on");
    SH.setSafetySettings(null);

    // A file git doesn't track yet counts too: a warning (an index) lists but holds nothing, a reset in a deploy file holds.
    await put("db/migrations/003_index.sql", "DROP INDEX idx_users_email;\n");
    await put(".github/workflows/deploy.yml", "jobs:\n  go:\n    steps:\n      - run: npx prisma migrate reset --force\n");
    SH.unkeepSkip(dir, h.data[0].key);
    const more = await SH.readHardChecks(dir, { fresh: true });
    assert.deepEqual(more.data.map((f) => [f.kind, f.severity]).sort(), [["drop-column", "holds"], ["drop-index", "warn"], ["reset", "holds"]]);
    hold = await SH.mergeHold(dir);
    assert.equal(hold.counts.data, 2);
    assert.deepEqual(hold.items.sort(), [".github/workflows/deploy.yml:4", "db/migrations/002_drop_legacy.sql:3"]);
    assert.equal(H.heldWords(hold.counts), "Held: 2 data risks");
    // Keep one of two: the other still holds.
    SH.keepDecision(dir, more.data.find((f) => f.kind === "reset").key, "A throwaway preview database");
    assert.equal((await SH.mergeHold(dir)).counts.data, 1);
  } finally {
    SH.setSafetySettings(null);
    SH.resetHardChecks();
    await rm(dir, { recursive: true, force: true });
  }
}

console.log("data: all passed");
