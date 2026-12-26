CREATE TABLE IF NOT EXISTS creator_reference_run (
  id VARCHAR(64) PRIMARY KEY,
  project_id VARCHAR(90) NOT NULL,
  created_at VARCHAR(40) NOT NULL,
  state VARCHAR(16) NOT NULL,
  metadata LONGTEXT NOT NULL,
  evidence LONGTEXT
);

CREATE TABLE IF NOT EXISTS creator_reference_artifact (
  run_id VARCHAR(64) NOT NULL,
  artifact_path VARCHAR(512) NOT NULL,
  content LONGBLOB NOT NULL,
  PRIMARY KEY (run_id, artifact_path),
  FOREIGN KEY (run_id) REFERENCES creator_reference_run(id)
);

CREATE TABLE IF NOT EXISTS workspace_document (
 id VARCHAR(64) NOT NULL PRIMARY KEY,
 payload LONGTEXT NOT NULL,
 revision BIGINT NOT NULL DEFAULT 0,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS media_file (
 id VARCHAR(64) NOT NULL PRIMARY KEY,
 original_name VARCHAR(255) NOT NULL,
 storage_name VARCHAR(80) NOT NULL,
 media_type VARCHAR(120) NOT NULL,
 byte_size BIGINT NOT NULL,
 sha256 VARCHAR(64) NOT NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS agent_run (
 id VARCHAR(100) NOT NULL PRIMARY KEY,
 project_id VARCHAR(90) NOT NULL,
 node_id VARCHAR(5) NOT NULL,
 payload LONGTEXT NOT NULL,
 input_fingerprint VARCHAR(64) NOT NULL,
 state VARCHAR(40) NOT NULL,
 created_at VARCHAR(50) NOT NULL,
 deleted_at VARCHAR(50)
);
CREATE TABLE IF NOT EXISTS agent_run_dispatch (
 run_id VARCHAR(100) NOT NULL PRIMARY KEY,
 attempts INT NOT NULL DEFAULT 0,
 last_error VARCHAR(500),
 updated_at VARCHAR(50) NOT NULL
);

CREATE TABLE IF NOT EXISTS comfy_run (
 id VARCHAR(100) NOT NULL PRIMARY KEY,
 project_id VARCHAR(90) NOT NULL,
 node_id VARCHAR(5) NOT NULL,
 template_id VARCHAR(100) NOT NULL,
 prompt_id VARCHAR(36) NOT NULL,
 payload LONGTEXT NOT NULL,
 input_fingerprint VARCHAR(64) NOT NULL,
 state VARCHAR(30) NOT NULL,
 created_at VARCHAR(50) NOT NULL,
 message VARCHAR(1000),
 file_ref VARCHAR(150),
 sha256 VARCHAR(64),
 byte_size BIGINT,
 adopted BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS visual_generation_job (
 id VARCHAR(100) NOT NULL PRIMARY KEY,
 project_id VARCHAR(90) NOT NULL,
 need_id VARCHAR(100) NOT NULL,
 batch_id VARCHAR(100) NOT NULL,
 state VARCHAR(40) NOT NULL,
 payload LONGTEXT NOT NULL,
 error VARCHAR(500),
 submitted_at VARCHAR(50),
 created_at VARCHAR(50) NOT NULL,
 updated_at VARCHAR(50) NOT NULL
);

CREATE TABLE IF NOT EXISTS music_generation_job (
 id VARCHAR(100) NOT NULL PRIMARY KEY,
 project_id VARCHAR(90) NOT NULL,
 prompt VARCHAR(1000) NOT NULL,
 lyrics VARCHAR(3000) NOT NULL,
 instrumental BOOLEAN NOT NULL,
 duration_seconds INT NOT NULL,
 state VARCHAR(20) NOT NULL,
 message VARCHAR(500) NOT NULL,
 worker_job_id VARCHAR(128),
 file_id VARCHAR(64),
 file_ref VARCHAR(150),
 sha256 VARCHAR(64),
 byte_size BIGINT,
 created_at VARCHAR(50) NOT NULL,
 updated_at VARCHAR(50) NOT NULL
);
