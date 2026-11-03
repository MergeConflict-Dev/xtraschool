-- A separate database for the API test suite, so running tests never touches
-- development data. Created before extensions so that it gets them too.
SELECT 'CREATE DATABASE extraschool_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'extraschool_test')\gexec
