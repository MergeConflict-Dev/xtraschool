"""SQLAlchemy models.

Every model must be imported here. Alembic's autogenerate compares the
database against Base.metadata, and a model that nothing imports is invisible
to it -- the migration comes back empty and the table is silently never
created.
"""

from extraschool_api.models.audit import AuditLine
from extraschool_api.models.auth import LoginAttempt, PasswordResetToken, Session
from extraschool_api.models.base import Base, Timestamped, UUIDPrimaryKey
from extraschool_api.models.email import EmailLog, EmailStatus, EmailSuppression
from extraschool_api.models.evaluation import (
    Evaluation,
    EvaluationBookmark,
    EvaluationStatus,
    Module,
)
from extraschool_api.models.exam_session import ExamSession, ExamSessionWord
from extraschool_api.models.examiner import (
    ExaminerCodeRequest,
    ExaminerDevice,
    ExaminerOtp,
    ExaminerSession,
)
from extraschool_api.models.folder import Folder, FolderKind
from extraschool_api.models.intake import BatchStatus, Entry, Reading, Sheet, UploadBatch
from extraschool_api.models.print_run import PrintRun
from extraschool_api.models.review import HumanCheckRule, MarkReview
from extraschool_api.models.role_grant import RoleGrant
from extraschool_api.models.rubric import AiResult, Rubric, RubricVersion
from extraschool_api.models.scoring_run import ScoringRun, ScoringRunItem
from extraschool_api.models.setting import SPELLBEE_SCOPES_KEY, AppSetting
from extraschool_api.models.student import Student
from extraschool_api.models.task_run import TaskRun, TaskStatus
from extraschool_api.models.user import User
from extraschool_api.models.word import Scope, Word

__all__ = [
    "SPELLBEE_SCOPES_KEY",
    "AiResult",
    "AppSetting",
    "AuditLine",
    "Base",
    "BatchStatus",
    "EmailLog",
    "EmailStatus",
    "EmailSuppression",
    "Entry",
    "Evaluation",
    "EvaluationBookmark",
    "EvaluationStatus",
    "ExamSession",
    "ExamSessionWord",
    "ExaminerCodeRequest",
    "ExaminerDevice",
    "ExaminerOtp",
    "ExaminerSession",
    "Folder",
    "FolderKind",
    "HumanCheckRule",
    "LoginAttempt",
    "MarkReview",
    "Module",
    "PasswordResetToken",
    "PrintRun",
    "Reading",
    "RoleGrant",
    "Rubric",
    "RubricVersion",
    "Scope",
    "ScoringRun",
    "ScoringRunItem",
    "Session",
    "Sheet",
    "Student",
    "TaskRun",
    "TaskStatus",
    "Timestamped",
    "UUIDPrimaryKey",
    "UploadBatch",
    "User",
    "Word",
]
