"""与作品库同在 MySQL 的媒体 Worker 受理记录。"""
import pymysql

from .voice_database import connect


class MediaWorkerStore:
    def check(self):
        with connect() as db, db.cursor() as cursor:
            cursor.execute("SELECT id FROM creator_media_worker_job LIMIT 0")

    def get(self, job_id):
        with connect() as db, db.cursor() as cursor:
            cursor.execute("SELECT * FROM creator_media_worker_job WHERE id=%s", (job_id,))
            return cursor.fetchone()

    def claim(self, job_id, request_hash, model, estimate):
        """先提交本地受理记录，再发出可能计费的请求。"""
        with connect() as db, db.cursor() as cursor:
            try:
                cursor.execute(
                    """INSERT INTO creator_media_worker_job
                       (id, request_hash, model_id, protocol, remote_model_id, estimated_cost_cents, state)
                       VALUES (%s, %s, %s, %s, %s, %s, 'SUBMITTING')""",
                    (job_id, request_hash, model.id, model.protocol, model.remote_id, estimate),
                )
            except pymysql.err.IntegrityError as error:
                if error.args[0] != 1062:
                    raise
                return False
            db.commit()
            return True

    def submitted(self, job_id, external_id):
        with connect() as db, db.cursor() as cursor:
            cursor.execute(
                """UPDATE creator_media_worker_job SET state='RUNNING', external_id=%s
                   WHERE id=%s AND state='SUBMITTING'""",
                (external_id, job_id),
            )
            db.commit()

    def cancelled(self, job_id):
        with connect() as db, db.cursor() as cursor:
            cursor.execute(
                """UPDATE creator_media_worker_job SET state='CANCELLED'
                   WHERE id=%s AND state IN ('SUBMITTING', 'RUNNING')""",
                (job_id,),
            )
            db.commit()

    def failed(self, job_id, state, message):
        with connect() as db, db.cursor() as cursor:
            cursor.execute(
                """UPDATE creator_media_worker_job SET state=%s, message=%s
                   WHERE id=%s AND state IN ('SUBMITTING', 'RUNNING')""",
                (state, message, job_id),
            )
            db.commit()
